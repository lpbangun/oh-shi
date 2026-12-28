/**
 * The daily stop: visitors and agents together may read this many database rows
 * in one day (UTC). The Cloudflare plan includes 25 billion rows a month; after
 * that each billion costs $1, and one robot could read hundreds of billions.
 *
 * The parts stop one after the other. The main pages never stop, because
 * Cloudflare stores them and few requests make them again. The scheduled jobs
 * send the ingest token, so nothing here stops them, and their rows do not count.
 */
export const ROWS_A_DAY = {
  /** New searches, lists and exports: about 7,000 searches of 56,000 rows. */
  search: 400_000_000,
  /** The page of one job or one company. */
  page: 500_000_000,
  /** What scheduled jobs without the token read. 700 million a day stays under 22 billion a month. */
  jobs: 700_000_000,
} as const;

export const PAUSE_TEXT = "New searches are paused until 00:00 UTC, because today's free database allowance is used. The main pages and recent searches still work.";

const MAIN_PAGE = /^\/(?:postings|companies|raises|connect|how-it-works|about|privacy|terms|skill\.md|llms\.txt|robots\.txt|agent-policy\.json|home-lists\/[a-z]+)?$/;
const ONE_PAGE = /^\/(?:(?:company|job|logo|site-shots)\/|[^?]*\.rsc$|_)/;
const JOB_READS = /^\/api\/v1\/(?:coverage|boards|pipeline|raises|companies|trackers)(?:\/|$)/;
/** MCP asks for a stored answer first, and then stops by itself (app/api/mcp). A person can ask for removal on each day. */
const NEVER = /^\/(?:api\/(?:internal\/|mcp$|removal$)|removal$|assets\/)/;
/** What a link from a newsletter or another site adds to an address. It asks for nothing. */
const LINK_MARK = /^(?:utm_.*|ref|gclid|fbclid)$/;

/** The rows after which this address stops. A question in the address makes a new answer, so it is a search. */
export function rowLimit({ pathname, searchParams }: URL) {
  const names = [...searchParams.keys()].filter((name) => name !== "_rsc");
  const asks = names.some((name) => !LINK_MARK.test(name));
  const marked = names.length > 0;
  if (NEVER.test(pathname) || (!asks && !marked && MAIN_PAGE.test(pathname))) return Infinity;
  if (JOB_READS.test(pathname)) return ROWS_A_DAY.jobs;
  return !asks && (ONE_PAGE.test(pathname) || MAIN_PAGE.test(pathname)) ? ROWS_A_DAY.page : ROWS_A_DAY.search;
}

/** One Worker knows the total of all Workers this well. */
const KNOWN_MS = 30_000;
/** Fewer rows than this wait for the next request, so that small reads do not each cost a write. */
const BOOK_FROM = 5_000;
const state = { day: "", total: 0, knownAt: 0, waiting: 0 };
const key = (day: string) => `public_rows:${day}`;

function today(now: number) {
  const day = new Date(now).toISOString().slice(0, 10);
  if (state.day !== day) Object.assign(state, { day, total: 0, knownAt: 0, waiting: 0 });
  return day;
}

export function countRows(rows: number, now = Date.now()) {
  today(now);
  state.waiting += rows;
}

/** Adds the rows of this Worker to the total in the database. Call it after the answer. */
export async function bookRows(db: D1Database, now = Date.now()) {
  const day = today(now);
  const rows = state.waiting;
  if (rows < BOOK_FROM) return;
  state.waiting = 0;
  try {
    const row = await db.prepare(`INSERT INTO app_meta (key, value) VALUES (?1, ?2)
      ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + ?2 AS TEXT) RETURNING value`)
      .bind(key(day), String(rows)).first<{ value: string }>();
    if (state.day === day) Object.assign(state, { total: Number(row?.value || 0), knownAt: now });
  } catch (error) {
    if (state.day === day) state.waiting += rows;
    console.error("The rows of today are not booked yet.", error);
  }
}

/** True when this much was read today. A total that cannot be read stops nobody. */
export async function isUsedUp(db: D1Database, limit: number, now = Date.now()) {
  if (limit === Infinity) return false;
  const day = today(now);
  if (now - state.knownAt > KNOWN_MS) {
    try {
      const row = await db.prepare("SELECT value FROM app_meta WHERE key = ?").bind(key(day)).first<{ value: string }>();
      if (state.day === day) Object.assign(state, { total: Number(row?.value || 0), knownAt: now });
    } catch { /* the last known total */ }
  }
  return state.total + state.waiting >= limit;
}

/** For tests. */
export const forgetRows = () => { state.day = ""; };

export function pauseResponse({ pathname }: URL, now = Date.now()) {
  const headers = { "Cache-Control": "no-store", "Retry-After": String(Math.ceil((86_400_000 - now % 86_400_000) / 1000)) };
  if (pathname.startsWith("/api/")) return Response.json({ error: "paused", message: PAUSE_TEXT }, { status: 503, headers });
  const plain = pathname === "/find" || /\.[a-z]+$/.test(pathname);
  return new Response(plain ? PAUSE_TEXT : `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Searches are paused · OH SHI</title>
<body style="font:18px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.25rem"><h1 style="font-size:1.6rem">New searches are paused for today</h1>
<p>${PAUSE_TEXT}</p><p><a href="/postings">Newest jobs</a> · <a href="/companies">Companies</a> · <a href="/raises">Raises</a> · <a href="/">Home</a></p></body></html>`,
  { status: 503, headers: { ...headers, "Content-Type": `text/${plain ? "plain" : "html"}; charset=utf-8` } });
}
