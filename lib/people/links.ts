/**
 * A raise can come from a person's post. The post tells us about the raise, but
 * the link names the person, so it is not public and does not stay for long.
 */
import { ensurePeopleSchema, handleHash } from "./store";

/** The account that a post or profile address names, written as we store it: "ann" for X, "in/ann" for LinkedIn. */
export function accountIn(link: string): string | null {
  const x = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/@?(\w{1,15})(?:\/status\/|\/?$)/i.exec(link);
  if (x) return x[1].toLowerCase();
  const linkedIn = /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in\/([\w%-]+)|posts\/([\w%-]+?)_)/i.exec(link);
  return linkedIn ? `in/${linkedIn[1] || linkedIn[2]}`.toLowerCase() : null;
}

/**
 * True for a post or profile on X or LinkedIn. Such a link names a person, so we never show it as the source
 * of a raise, and we never store it as the source of a change. The cards of people who hire have own rules.
 */
export function isPersonLink(link: string): boolean {
  return URL.canParse(link) && /(?:^|\.)(?:x|twitter|linkedin)\.com$/i.test(new URL(link).hostname);
}
export const isPublicSource = (link: string) => Boolean(link) && !isPersonLink(link);

/** Takes away the records whose source is a post of a deleted person. */
export async function withoutRemoved<T extends { evidenceUrl: string }>(db: D1Database, rows: T[]): Promise<T[]> {
  const accounts = [...new Set(rows.map((row) => accountIn(row.evidenceUrl)).filter((item): item is string => Boolean(item)))];
  if (!accounts.length) return rows;
  await ensurePeopleSchema(db);
  const hashes = new Map(await Promise.all(accounts.map(async (account) => [account, await handleHash(account)] as const)));
  const removed = new Set((await db.prepare("SELECT handle_hash AS hash FROM people_removed WHERE handle_hash IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify([...hashes.values()])).all<{ hash: string }>()).results.map((row) => row.hash));
  return rows.filter((row) => !removed.has(hashes.get(accountIn(row.evidenceUrl) || "") || ""));
}

/** Deletes a person's links from the raises. A raise that had no other source goes too. */
export async function deleteRaiseLinks(db: D1Database, account: string) {
  const name = account.replace(/^@/, "").toLowerCase();
  const needle = name.startsWith("in/") ? `/posts/${name.slice(3)}_` : `/${name}/status/`;
  const rows = await db.prepare("SELECT id, source_url AS source, evidence_json AS evidence FROM raises WHERE instr(lower(source_url || evidence_json), ?) > 0")
    .bind(needle).all<{ id: string; source: string; evidence: string }>();
  const changes = rows.results.flatMap(({ id, source, evidence }) => {
    const all = JSON.parse(evidence || "[]") as string[];
    const kept = all.filter((link) => accountIn(link) !== name);
    const newSource = accountIn(source) === name ? kept[0] : source;
    if (kept.length === all.length && newSource === source) return [];
    return [newSource ? db.prepare("UPDATE raises SET source_url=?, evidence_json=? WHERE id=?").bind(newSource, JSON.stringify(kept), id)
      : db.prepare("DELETE FROM raises WHERE id=?").bind(id)];
  });
  if (changes.length) await db.batch(changes);
  return changes.length;
}

/** After POST_DAYS, a raise keeps its facts and its other sources, but no link to a post. */
export async function forgetRaisePosts(db: D1Database, before: string) {
  const rows = await db.prepare(`SELECT id, source_url AS source, evidence_json AS evidence FROM raises
    WHERE announced_on < ? AND source_url || evidence_json <> 'https://x.com/[]'
      AND (source_url || evidence_json LIKE '%x.com/%' OR source_url || evidence_json LIKE '%twitter.com/%' OR source_url || evidence_json LIKE '%linkedin.com/%')`)
    .bind(before.slice(0, 10)).all<{ id: string; source: string; evidence: string }>();
  const changes = rows.results.flatMap(({ id, source, evidence }) => {
    const all = JSON.parse(evidence || "[]") as string[];
    const kept = all.filter(isPublicSource);
    if (kept.length === all.length && isPublicSource(source)) return [];
    // The column cannot be empty; the bare address says "a post on X" and names nobody.
    return [db.prepare("UPDATE raises SET source_url=?, evidence_json=? WHERE id=?").bind(isPublicSource(source) ? source : kept[0] || "https://x.com/", JSON.stringify(kept), id)];
  });
  for (let index = 0; index < changes.length; index += 50) await db.batch(changes.slice(index, index + 50));
}
