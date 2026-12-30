/** D1 persistence for the pool of people we read and their hiring statements. */
import { ensureRadarSchema } from "../radar/store";
import { PEOPLE_SCHEMA_STATEMENTS } from "./schema-sql";
import { realDatabase } from "../watched-db";
import { deleteRaiseLinks, forgetRaisePosts } from "./links";

export type PoolPerson = { handle: string; name: string; bio: string };
export type BoardStatus = "posted" | "unposted" | "unknown";
export type ContactAsk = "dm" | "email" | "form" | "comment";
/** Who wrote the post, seen from the job: a founder, the manager of the role or leader of that team, a recruiter, or anyone else. */
export const POSTERS = ["founder", "manager", "recruiter", "other"] as const;
export type Poster = (typeof POSTERS)[number];
/** Public posts are shown for 14 days. After that we keep the company, roles and date, but not the person. */
export const POST_DAYS = 14;
/** Months that a person stays in the pool after the last hiring post that we saw. */
export const POOL_MONTHS = 6;
export type HiringStatement = {
  /** The post id. */
  id: string;
  url: string;
  personName: string;
  personHandle: string;
  personTitle: string | null;
  companyName: string;
  companyDomain: string | null;
  /** Roles the person named; empty when they named none. */
  roles: string[];
  /** The named roles that a complete read of the company's job board did not show. */
  unpostedRoles: string[];
  contact: ContactAsk | null;
  postedAt: string;
  boardStatus: BoardStatus;
  boardUrl: string | null;
  boardRoleCount: number | null;
  boardCheckedAt: string | null;
  /** The place that the post names. We never store the words of a post. */
  place?: string | null;
  poster?: Poster | null;
  /** Replies to the post when we read it. Null when the search does not give a number. */
  replies?: number | null;
};

const ready = new WeakSet<object>();
export async function ensurePeopleSchema(db: D1Database) {
  if (ready.has(realDatabase(db))) return;
  await db.batch(PEOPLE_SCHEMA_STATEMENTS.map((statement) => db.prepare(statement)));
  ready.add(realDatabase(db));
}

/** An X handle, or "in/name" for a person on LinkedIn, so the two never mix. */
export const HANDLE = /^(?:[A-Za-z0-9_]{1,15}|in\/[\w%-]{3,100})$/;
const DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/;
const CONTACTS = new Set(["dm", "email", "form", "comment"]);
const STATUSES = new Set(["posted", "unposted", "unknown"]);
const POST_URL = /^https:\/\/(?:(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status\/\d+|www\.linkedin\.com\/(?:posts\/[\w%.-]+|feed\/update\/urn:li:(?:activity|share|ugcPost):\d+)\/?)$/;

function httpsUrl(value: unknown) {
  try { return typeof value === "string" && new URL(value).protocol === "https:"; } catch { return false; }
}
const text = (value: unknown, max: number) => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
const isoTime = (value: unknown) => {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};
const roleList = (value: unknown) => Array.isArray(value)
  ? value.map((item) => text(item, 80)).filter((item): item is string => Boolean(item)).slice(0, 8) : [];

export function validatePoolPerson(value: unknown): PoolPerson | string {
  const item = value as Record<string, unknown> | null;
  const handle = String(item?.handle || "").replace(/^@/, "");
  if (!HANDLE.test(handle)) return "handle";
  return { handle, name: text(item?.name, 100) || handle, bio: text(item?.bio, 500) || "" };
}

/** Returns the clean record, or the name of the first bad field. */
export function validateStatement(value: unknown): HiringStatement | string {
  const item = value as Record<string, unknown> | null;
  if (!item || typeof item !== "object") return "not an object";
  if (!/^\d{5,25}$/.test(String(item.id || ""))) return "id";
  if (typeof item.url !== "string" || !POST_URL.test(item.url)) return "url";
  if (!HANDLE.test(String(item.personHandle || ""))) return "personHandle";
  if (item.url.includes("linkedin.com") !== String(item.personHandle).startsWith("in/")) return "personHandle";
  const personName = text(item.personName, 100);
  if (!personName) return "personName";
  const companyName = text(item.companyName, 100);
  if (!companyName) return "companyName";
  const companyDomain = item.companyDomain ?? null;
  if (companyDomain !== null && !DOMAIN.test(String(companyDomain))) return "companyDomain";
  const postedAt = isoTime(item.postedAt);
  if (!postedAt) return "postedAt";
  if (!STATUSES.has(String(item.boardStatus))) return "boardStatus";
  if (item.contact != null && !CONTACTS.has(String(item.contact))) return "contact";
  if (item.boardUrl != null && !httpsUrl(item.boardUrl)) return "boardUrl";
  const count = item.boardRoleCount ?? null;
  if (count !== null && !(Number.isInteger(count) && Number(count) >= 0)) return "boardRoleCount";
  if (item.poster != null && !POSTERS.includes(item.poster as Poster)) return "poster";
  if (item.replies != null && !(Number.isInteger(item.replies) && Number(item.replies) >= 0)) return "replies";
  const roles = roleList(item.roles);
  const unpostedRoles = roleList(item.unpostedRoles).filter((role) => roles.includes(role));
  // "Unposted" is a claim about a named role, never about a general "we are hiring".
  if (item.boardStatus === "unposted" && !unpostedRoles.length) return "unpostedRoles";
  return {
    id: String(item.id), url: item.url, personName, personHandle: String(item.personHandle),
    personTitle: text(item.personTitle, 60), companyName, companyDomain: companyDomain as string | null,
    roles, unpostedRoles: item.boardStatus === "unposted" ? unpostedRoles : [],
    contact: (item.contact as ContactAsk | null) ?? null, postedAt,
    boardStatus: item.boardStatus as BoardStatus, boardUrl: (item.boardUrl as string | null) ?? null,
    boardRoleCount: count as number | null, boardCheckedAt: isoTime(item.boardCheckedAt),
    place: text(item.place, 60), poster: (item.poster as Poster | null) ?? null, replies: (item.replies as number | null) ?? null,
  };
}

async function inBatches(db: D1Database, statements: D1PreparedStatement[]) {
  for (let index = 0; index < statements.length; index += 50) await db.batch(statements.slice(index, index + 50));
  return statements.length;
}

const handleKey = (handle: string) => handle.replace(/^@/, "").toLowerCase();

/** SHA-256 of the handle: enough to refuse a deleted person later without keeping who it was in plain text. */
export async function handleHash(handle: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(handleKey(handle)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Part of each insert, so a delete that lands during an import still wins. */
export const NOT_REMOVED = "WHERE NOT EXISTS (SELECT 1 FROM people_removed WHERE handle_hash = ?)";

export async function persistPool(db: D1Database, people: PoolPerson[], now = new Date().toISOString()) {
  await ensurePeopleSchema(db);
  return inBatches(db, await Promise.all(people.map(async (person) => db.prepare(`INSERT INTO people_pool (handle, name, bio, added_at)
    SELECT ?, ?, ?, ? ${NOT_REMOVED} ON CONFLICT(handle) DO UPDATE SET name=excluded.name, bio=excluded.bio
    WHERE people_pool.hidden=0 AND (people_pool.name <> excluded.name OR people_pool.bio <> excluded.bio)`)
    .bind(handleKey(person.handle), person.name, person.bio, now, await handleHash(person.handle)))));
}

/**
 * Upsert statements. Once a role is found on the board it stays "posted": a
 * role that later leaves the board was filled or closed, it is not unposted.
 * A check that could not read the board never replaces an earlier answer.
 * `hold` keeps statements that are new off the site until reviewStatements approves them.
 */
export async function persistStatements(db: D1Database, rows: HiringStatement[], now = new Date().toISOString(), hold = false) {
  await ensurePeopleSchema(db);
  // First, so a new statement is never visible between the two writes.
  if (hold) await inBatches(db, await Promise.all(rows.map(async (row) => db.prepare(`INSERT INTO hiring_review (statement_id, held_at)
    SELECT ?, ? ${NOT_REMOVED} AND NOT EXISTS (SELECT 1 FROM hiring_statements WHERE id = ?) ON CONFLICT(statement_id) DO NOTHING`)
    .bind(row.id, now, await handleHash(row.personHandle), row.id))));
  const takeNew = "(excluded.board_status <> 'unknown' AND hiring_statements.board_status <> 'posted')";
  const stored = await inBatches(db, await Promise.all(rows.map(async (row) => db.prepare(`INSERT INTO hiring_statements (
      id, url, person_name, person_handle, person_title, company_name, company_domain, roles_json, unposted_roles_json,
      contact, posted_at, board_status, board_url, board_role_count, board_checked_at, first_seen_at, updated_at
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${NOT_REMOVED}
    ON CONFLICT(id) DO UPDATE SET
      company_domain=COALESCE(hiring_statements.company_domain, excluded.company_domain),
      unposted_roles_json=CASE WHEN ${takeNew} THEN excluded.unposted_roles_json ELSE hiring_statements.unposted_roles_json END,
      board_status=CASE WHEN ${takeNew} THEN excluded.board_status ELSE hiring_statements.board_status END,
      board_url=COALESCE(excluded.board_url, hiring_statements.board_url),
      board_role_count=COALESCE(excluded.board_role_count, hiring_statements.board_role_count),
      board_checked_at=COALESCE(excluded.board_checked_at, hiring_statements.board_checked_at),
      updated_at=excluded.updated_at`).bind(
    row.id, row.url, row.personName, handleKey(row.personHandle), row.personTitle, row.companyName, row.companyDomain,
    JSON.stringify(row.roles), JSON.stringify(row.unpostedRoles), row.contact, row.postedAt, row.boardStatus,
    row.boardUrl, row.boardRoleCount, row.boardCheckedAt, now, now,
    await handleHash(row.personHandle),
  ))));
  // In the pool, added_at is the date of the last hiring post that we saw, or the date we added the person.
  await inBatches(db, rows.map((row) => db.prepare("UPDATE people_pool SET added_at=? WHERE handle=? AND added_at<?").bind(row.postedAt, handleKey(row.personHandle), row.postedAt)));
  await inBatches(db, await Promise.all(rows.filter((row) => row.place).map(async (row) => db.prepare(`INSERT INTO hiring_post_place (statement_id, person_handle, place)
    SELECT ?, ?, ? ${NOT_REMOVED} ON CONFLICT(statement_id) DO UPDATE SET place=excluded.place`)
    .bind(row.id, handleKey(row.personHandle), row.place, await handleHash(row.personHandle)))));
  await inBatches(db, await Promise.all(rows.filter((row) => row.poster).map(async (row) => db.prepare(`INSERT INTO hiring_post_contact (statement_id, person_handle, poster, replies)
    SELECT ?, ?, ?, ? ${NOT_REMOVED} ON CONFLICT(statement_id) DO UPDATE SET poster=excluded.poster, replies=excluded.replies`)
    .bind(row.id, handleKey(row.personHandle), row.poster, row.replies ?? null, await handleHash(row.personHandle)))));
  return stored;
}

/** Approve held statements for the site, or refuse them. A refused statement stays hidden, so a later scan cannot bring it back. */
export async function reviewStatements(db: D1Database, approve: string[], reject: string[], now = new Date().toISOString()) {
  await ensurePeopleSchema(db);
  await inBatches(db, reject.map((id) => db.prepare("UPDATE hiring_statements SET hidden=1, updated_at=? WHERE id=?").bind(now, id)));
  await inBatches(db, [...approve, ...reject].map((id) => db.prepare("DELETE FROM hiring_review WHERE statement_id=?").bind(id)));
}

/** In the place of the bio: we hid this person ourselves, so a refused request must not show the person again. */
const HIDDEN_BY_US = "hidden by us";

/** Take a person off the page and stop reading their posts, but keep the records. Use deletePerson to remove them. */
export async function hidePerson(db: D1Database, handle: string, now = new Date().toISOString()) {
  await ensurePeopleSchema(db);
  const key = handleKey(handle);
  await db.batch([
    db.prepare(`INSERT INTO people_pool (handle, name, bio, hidden, added_at) VALUES (?, '', ?, 1, ?)
      ON CONFLICT(handle) DO UPDATE SET hidden=1, name='', bio=excluded.bio`).bind(key, HIDDEN_BY_US, now),
    db.prepare("UPDATE hiring_statements SET hidden=1, updated_at=? WHERE person_handle=?").bind(now, key),
  ]);
}

/** Take a person off every page and change nothing else, so that unpausePerson can undo it. */
export async function pausePerson(db: D1Database, handle: string, now = new Date().toISOString()) {
  await ensurePeopleSchema(db);
  await db.prepare("INSERT INTO people_pool (handle, name, bio, hidden, added_at) VALUES (?, '', '', 1, ?) ON CONFLICT(handle) DO UPDATE SET hidden=1")
    .bind(handleKey(handle), now).run();
}

export async function unpausePerson(db: D1Database, handle: string) {
  await ensurePeopleSchema(db);
  const key = handleKey(handle);
  await db.batch([
    // A row with no name was made by the pause: we did not read this person before.
    db.prepare("DELETE FROM people_pool WHERE handle=? AND name='' AND bio<>?").bind(key, HIDDEN_BY_US),
    db.prepare("UPDATE people_pool SET hidden=0 WHERE handle=? AND bio<>?").bind(key, HIDDEN_BY_US),
  ]);
}

/**
 * Delete a person and all their statements. Only a hash of the handle stays, and
 * every later import or scan refuses it. A new X handle counts as a new person.
 */
export async function deletePerson(db: D1Database, handle: string, now = new Date().toISOString()) {
  await ensurePeopleSchema(db);
  await ensureRadarSchema(db);
  const key = handleKey(handle);
  const [, , statements, pool, , , signals] = await db.batch([
    db.prepare("INSERT INTO people_removed (handle_hash, removed_at) VALUES (?, ?) ON CONFLICT(handle_hash) DO NOTHING").bind(await handleHash(key), now),
    db.prepare("DELETE FROM hiring_review WHERE statement_id IN (SELECT id FROM hiring_statements WHERE person_handle=?)").bind(key),
    db.prepare("DELETE FROM hiring_statements WHERE person_handle=?").bind(key),
    db.prepare("DELETE FROM people_pool WHERE handle=?").bind(key),
    db.prepare("DELETE FROM hiring_post_text WHERE person_handle=?").bind(key),
    db.prepare("DELETE FROM hiring_post_place WHERE person_handle=?").bind(key),
    db.prepare("DELETE FROM x_posts WHERE LOWER(author_handle)=?").bind(key),
    db.prepare("DELETE FROM hiring_post_contact WHERE person_handle=?").bind(key),
  ]);
  await deleteRaiseLinks(db, key);
  return { statements: statements.meta.changes, pool: pool.meta.changes, signals: signals.meta.changes };
}

/**
 * Take the person out of every post older than POST_DAYS: no name, handle, title, link or post id.
 * The company, the roles and the date stay, so our own history of who was hiring stays too.
 * It also deletes the words of every post: an older version stored them. And it takes people out of
 * the pool after POOL_MONTHS without a hiring post. A hidden person stays, so that nobody reads them again.
 */
export async function expirePosts(db: D1Database, now = new Date()) {
  await ensurePeopleSchema(db);
  await ensureRadarSchema(db);
  const before = new Date(now.getTime() - POST_DAYS * 86_400_000).toISOString();
  const poolBefore = new Date(now);
  poolBefore.setUTCMonth(poolBefore.getUTCMonth() - POOL_MONTHS);
  const old = "SELECT id FROM hiring_statements WHERE posted_at < ?";
  const newId = "'old-' || LOWER(HEX(RANDOMBLOB(12)))";
  await db.batch([
    db.prepare("DELETE FROM hiring_post_text"),
    db.prepare("DELETE FROM people_pool WHERE hidden=0 AND added_at < ?").bind(poolBefore.toISOString()),
    db.prepare("UPDATE x_posts SET text='' WHERE text<>''"),
    db.prepare(`DELETE FROM hiring_post_place WHERE statement_id IN (${old})`).bind(before),
    db.prepare(`DELETE FROM hiring_post_contact WHERE statement_id IN (${old})`).bind(before),
    db.prepare(`DELETE FROM hiring_review WHERE statement_id IN (${old})`).bind(before),
    db.prepare(`UPDATE hiring_statements SET id=${newId}, url='', person_name='', person_handle='', person_title=NULL, contact=NULL
      WHERE posted_at < ? AND id NOT LIKE 'old-%'`).bind(before),
    db.prepare("DELETE FROM x_posts WHERE posted_at < ? AND kind='other'").bind(before),
    db.prepare(`UPDATE x_posts SET id=${newId}, url='', author_handle='', text='', job_links_json='[]'
      WHERE posted_at < ? AND id NOT LIKE 'old-%'`).bind(before),
  ]);
  await forgetRaisePosts(db, before);
}

export async function readPool(db: D1Database): Promise<PoolPerson[]> {
  await ensurePeopleSchema(db);
  return (await db.prepare("SELECT handle, name, bio FROM people_pool WHERE hidden=0 ORDER BY handle LIMIT 5000").all<PoolPerson>()).results;
}

type StatementRow = {
  id: string; url: string; person_name: string; person_handle: string; person_title: string | null;
  company_name: string; company_domain: string | null; roles_json: string; unposted_roles_json: string;
  contact: ContactAsk | null; posted_at: string; board_status: BoardStatus; board_url: string | null;
  board_role_count: number | null; board_checked_at: string | null; place: string | null; poster: Poster | null; replies: number | null;
};

/** Statements from the last `days` days, never older: the visible ones, or the ones that wait for review. */
export async function readStatements(db: D1Database, days: number, now = new Date(), held = false): Promise<HiringStatement[]> {
  await ensurePeopleSchema(db);
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = await db.prepare(`SELECT s.*, t.place, c.poster, c.replies FROM hiring_statements s
    LEFT JOIN hiring_post_place t ON t.statement_id = s.id
    LEFT JOIN hiring_post_contact c ON c.statement_id = s.id
    LEFT JOIN people_pool p ON p.handle = s.person_handle
    WHERE s.hidden=0 AND COALESCE(p.hidden, 0)=0 AND ${held ? "" : "NOT "}EXISTS (SELECT 1 FROM hiring_review r WHERE r.statement_id = s.id) AND s.posted_at >= ? AND s.posted_at <= ?
    ORDER BY s.posted_at DESC, s.id DESC LIMIT 300`).bind(since, now.toISOString()).all<StatementRow>();
  return rows.results.map((row) => ({
    id: row.id, url: row.url, personName: row.person_name, personHandle: row.person_handle, personTitle: row.person_title,
    companyName: row.company_name, companyDomain: row.company_domain, roles: JSON.parse(row.roles_json),
    unpostedRoles: JSON.parse(row.unposted_roles_json), contact: row.contact, postedAt: row.posted_at,
    boardStatus: row.board_status, boardUrl: row.board_url, boardRoleCount: row.board_role_count, boardCheckedAt: row.board_checked_at,
    place: row.place, poster: row.poster, replies: row.replies,
  }));
}
