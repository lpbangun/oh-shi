/**
 * Requests from the page /removal. A request about a person hides that person at
 * once and deletes the records a week later, with no work by hand. The week lets
 * us undo a request that somebody made for another person. All other requests
 * wait for an answer; the pipeline watch says that they wait, never what they say.
 */
import { visitorLimit } from "../visitor-limit";
import { deletePerson, ensurePeopleSchema, HANDLE, pausePerson, unpausePerson } from "./store";

/** drizzle/0038_removal_requests.sql must contain exactly this statement. */
export const REMOVALS_SCHEMA = `CREATE TABLE IF NOT EXISTS removal_requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('person','company','other')),
  handle TEXT,
  link TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('open','hidden','done','refused')),
  created_at TEXT NOT NULL,
  closed_at TEXT
)`;

export const KINDS = ["person", "company", "other"] as const;
type Kind = (typeof KINDS)[number];
type Status = "open" | "hidden" | "done" | "refused";
export type RemovalRequest = { id: string; kind: Kind; handle: string | null; link: string; note: string; status: Status; created_at: string; closed_at: string | null };

export const MAX_LINK = 300;
export const MAX_NOTE = 1000;
/** Days between hiding a person and deleting the records. */
export const DELETE_AFTER_DAYS = 7;
/** Days that we keep the words of an answered request. */
export const KEEP_ANSWERED_DAYS = 30;
/** One robot must not hide everybody: above this number in a day, a request waits for a person. Refused requests do not count. */
export const HIDE_PER_DAY = 10;
const STORE_PER_DAY = 200;
const DAY = 86_400_000;

export const visitorMayAsk = visitorLimit(5);

const ago = (now: Date, days: number) => new Date(now.getTime() - days * DAY).toISOString();
const ensureRemovals = (db: D1Database) => db.prepare(REMOVALS_SCHEMA).run();

/** The person that a link or a handle names: "ann" for X, "in/ann" for LinkedIn. Null when it names no person. */
export function handleFrom(link: string): string | null {
  const value = link.trim();
  const at = /^@([A-Za-z0-9_]{1,15})$/.exec(value);
  if (at) return at[1].toLowerCase();
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^(?:www|mobile|m|[a-z]{2})\./, "");
  const [first = "", second = ""] = url.pathname.split("/").filter(Boolean);
  let handle = "";
  if (host === "x.com" || host === "twitter.com") handle = /^(?:i|home|search|explore|settings|messages|intent|hashtag)$/i.test(first) ? "" : first.replace(/^@/, "");
  if (host === "linkedin.com" && first === "in") handle = `in/${second}`;
  // A LinkedIn post address starts with the profile name of its author.
  if (host === "linkedin.com" && first === "posts" && second.includes("_")) handle = `in/${second.split("_")[0]}`;
  return HANDLE.test(handle) ? handle.toLowerCase() : null;
}

/** A post address does not always name its author, but we know who wrote the posts that we show. */
async function authorOf(db: D1Database, link: string) {
  const post = /(?:status\/|activity[-:]|share[-:]|ugcPost[-:])(\d{5,25})/.exec(link)?.[1];
  if (!post) return null;
  const row = await db.prepare("SELECT person_handle FROM hiring_statements WHERE id = ?").bind(post).first<{ person_handle: string }>();
  return row?.person_handle || null;
}

/** Returns the clean request, or the name of the first bad field. */
export function validateRemoval(value: { kind?: unknown; link?: unknown; note?: unknown }): { kind: Kind; link: string; note: string } | string {
  const kind = KINDS.find((item) => item === value.kind);
  if (!kind) return "kind";
  const link = typeof value.link === "string" ? value.link.trim() : "";
  if (link.length < 2 || link.length > MAX_LINK) return "link";
  const note = typeof value.note === "string" ? value.note.trim() : "";
  if (note.length > MAX_NOTE) return "note";
  return { kind, link, note };
}

/** Stores a request and hides the person at once. Null means that today's limit is reached and nothing is stored. */
export async function askRemoval(db: D1Database, ask: { kind: Kind; link: string; note: string }, now = new Date()): Promise<{ id: string; status: "open" | "hidden" } | null> {
  await ensurePeopleSchema(db);
  await ensureRemovals(db);
  const since = ago(now, 1);
  const handle = ask.kind === "person" ? await authorOf(db, ask.link) ?? handleFrom(ask.link) : null;
  const id = crypto.randomUUID();
  // One statement counts and stores, so many requests at the same time cannot pass the limits together.
  const stored = await db.prepare(`INSERT INTO removal_requests (id, kind, handle, link, note, status, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, CASE WHEN ?3 IS NOT NULL AND people < ${HIDE_PER_DAY} THEN 'hidden' ELSE 'open' END, ?6
    FROM (SELECT COUNT(*) AS stored, COALESCE(SUM(handle IS NOT NULL), 0) AS people FROM removal_requests WHERE created_at >= ?7 AND status <> 'refused')
    WHERE stored < ${STORE_PER_DAY} RETURNING status`)
    .bind(id, ask.kind, handle, ask.link, ask.note, now.toISOString(), since).first<{ status: "open" | "hidden" }>();
  if (!stored) return null;
  const { status } = stored;
  if (handle && status === "hidden") {
    try { await pausePerson(db, handle, now.toISOString()); } catch (error) {
      // The visitor sees an error and sends the form again. A request that says "hidden" must be true.
      await db.prepare("DELETE FROM removal_requests WHERE id = ?").bind(id).run();
      throw error;
    }
  }
  return { id, status };
}

/** Deletes each person who was hidden a week ago, and the words of requests that were answered a month ago. */
export async function finishRemovals(db: D1Database, now = new Date()) {
  await ensureRemovals(db);
  const due = await db.prepare("SELECT id, handle FROM removal_requests WHERE status = 'hidden' AND created_at < ? ORDER BY created_at LIMIT 50")
    .bind(ago(now, DELETE_AFTER_DAYS)).all<{ id: string; handle: string }>();
  for (const { id, handle } of due.results) {
    await deletePerson(db, handle, now.toISOString());
    // The request names the person too.
    await db.prepare("UPDATE removal_requests SET status = 'done', handle = NULL, link = '', note = '', closed_at = ? WHERE id = ?").bind(now.toISOString(), id).run();
  }
  await db.prepare("UPDATE removal_requests SET handle = NULL, link = '', note = '' WHERE status IN ('done','refused') AND closed_at < ? AND link <> ''")
    .bind(ago(now, KEEP_ANSWERED_DAYS)).run();
  return due.results.length;
}

/** People hidden in one day, above which the watch asks a person to look: the form can be used against others. */
export const MANY_HIDDEN = 3;

export async function hiddenToday(db: D1Database, now = new Date()) {
  await ensureRemovals(db);
  return (await db.prepare("SELECT COUNT(*) AS n FROM removal_requests WHERE status = 'hidden' AND created_at >= ?").bind(ago(now, 1)).first<{ n: number }>())?.n ?? 0;
}

export async function readRemovals(db: D1Database) {
  await ensureRemovals(db);
  return (await db.prepare("SELECT * FROM removal_requests WHERE status IN ('open','hidden') ORDER BY created_at LIMIT 200").all<RemovalRequest>()).results;
}

/** Ends a request by hand. "done" deletes the person that it names; "refused" shows that person again. False when no such request waits. */
export async function answerRemoval(db: D1Database, id: string, answer: "done" | "refused", now = new Date()) {
  await ensurePeopleSchema(db);
  await ensureRemovals(db);
  const row = await db.prepare("SELECT handle, status FROM removal_requests WHERE id = ? AND status IN ('open','hidden')").bind(id).first<{ handle: string | null; status: Status }>();
  if (!row) return false;
  if (row.handle && answer === "done") await deletePerson(db, row.handle, now.toISOString());
  if (row.handle && answer === "refused" && row.status === "hidden") {
    // Another request for the same person still counts.
    const other = await db.prepare("SELECT 1 AS yes FROM removal_requests WHERE handle = ? AND status = 'hidden' AND id <> ? LIMIT 1").bind(row.handle, id).first();
    if (!other) await unpausePerson(db, row.handle);
  }
  const forget = row.handle && answer === "done" ? ", handle = NULL, link = '', note = ''" : "";
  await db.prepare(`UPDATE removal_requests SET status = ?, closed_at = ?${forget} WHERE id = ?`).bind(answer, now.toISOString(), id).run();
  return true;
}
