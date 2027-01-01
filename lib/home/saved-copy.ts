/**
 * The figures of the home page change a few times a day, but reading them takes about 25
 * queries over every open job. So the result is kept as one row, and a view reads that row.
 *
 *  - younger than FRESH_MS: used as it is.
 *  - younger than OLD_MS: used as it is, and one request makes a new copy after it has answered.
 *  - older, or missing: made now. When that fails, the last copy is shown, whatever its age.
 *
 * Do not use it for the posts of people: a person who is deleted must leave the page at once.
 */
/** One new copy of all home figures reads about 1 million rows: at 5 minutes that was 300 million a day. */
export const FRESH_MS = 30 * 60_000;
/** A day: on a quiet day, no visitor should wait for a new copy (8 seconds on 1 January) when one from this morning is there. */
export const OLD_MS = 24 * 60 * 60_000;
/** One request makes the new copy. After this time another one may try. */
const CLAIM_MS = 60_000;
/** Raise it when the shape of a saved value changes, so a new release never reads an old shape. */
const SHAPE = 3;

type Copy<T> = { at: number; value: T };
const memory = new Map<string, Copy<unknown>>();
export const forgetCopies = () => memory.clear();

type Options = {
  later: (work: Promise<unknown>) => void;
  now?: () => number;
  /** How long a copy is used as it is. For figures that move slowly, at most OLD_MS. */
  freshMs?: number;
};

export async function savedCopy<T>(db: D1Database, name: string, load: () => Promise<T>, { later, now = Date.now, freshMs = FRESH_MS }: Options): Promise<T> {
  const key = `copy:${SHAPE}:${name}`;
  const isFresh = (copy: Copy<unknown> | null | undefined) => Boolean(copy && now() - copy.at < freshMs);
  let copy = memory.get(key) as Copy<T> | undefined;
  if (copy && isFresh(copy)) return copy.value;

  const stored = await read<T>(db, key);
  if (stored && (!copy || stored.at > copy.at)) { copy = stored; memory.set(key, stored); }
  if (copy && isFresh(copy)) return copy.value;

  const make = async () => {
    const value = await load();
    // Nothing is not a result: an empty database or a failed read must not replace a good copy.
    if (value === null || value === undefined) return value;
    const next = { at: now(), value };
    memory.set(key, next);
    await write(db, key, JSON.stringify(next)).catch((error) => console.error(`copy ${name} not stored`, error));
    return value;
  };
  if (copy && now() - copy.at < OLD_MS) {
    later((async () => { if (await claim(db, key, now())) await make(); })().catch((error) => console.error(`copy ${name} not made`, error)));
    return copy.value;
  }
  try {
    return (await make()) ?? copy?.value ?? (null as T);
  } catch (error) {
    if (!copy) throw error;
    console.error(`copy ${name} not made; the last one is shown`, error);
    return copy.value;
  }
}

/** A database without the table, or an unreadable row, only means that there is no copy. */
async function read<T>(db: D1Database, key: string): Promise<Copy<T> | null> {
  try {
    const row = await db.prepare("SELECT value FROM app_meta WHERE key = ?").bind(key).first<{ value: string }>();
    const copy = row ? JSON.parse(row.value) as Copy<T> : null;
    return copy && Number.isFinite(copy.at) ? copy : null;
  } catch {
    return null;
  }
}

const write = (db: D1Database, key: string, value: string) => db.prepare(
  "INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
).bind(key, value).run();

async function claim(db: D1Database, key: string, now: number) {
  const { meta } = await db.prepare(
    "INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE CAST(app_meta.value AS INTEGER) < ?",
  ).bind(`${key}:claim`, String(now), now - CLAIM_MS).run();
  return Number(meta.changes || 0) === 1;
}
