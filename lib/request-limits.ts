import { rowLimit, ROWS_A_DAY } from "./daily-stop";
import { visitorLimit } from "./visitor-limit";

/**
 * Limits for visitors and agents. The front door (worker/index.ts) asks them
 * before the store of answers, so a stored answer counts too. Cloudflare counts
 * on each of its machines and does not count exactly, so these stop a robot or a
 * sudden crowd; the daily stop (lib/daily-stop.ts) is the limit on cost.
 */
export type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };
export type LimitBindings = { VISITOR_LIMIT?: Limiter; AGENT_LIMIT?: Limiter; ALL_LIMIT?: Limiter; SEARCH_LIMIT?: Limiter; LOGO_LIMIT?: Limiter };

/** The numbers go into the deploy through vite.config.ts. A new limit goes last, because its place in this list is its id at Cloudflare. */
export const LIMITS = {
  /** One address, pages and API. One page view can fetch 10 more pages in advance. */
  VISITOR_LIMIT: { limit: 300, period: 60 },
  /** One address, MCP calls. Higher than searches, because all people who use one chat app can share its addresses. */
  AGENT_LIMIT: { limit: 120, period: 60 },
  /** The searches and MCP calls of everybody together: it keeps the database free for the scheduled jobs. */
  ALL_LIMIT: { limit: 80, period: 10 },
  /** One address, searches, lists and exports: these read the most rows. */
  SEARCH_LIMIT: { limit: 60, period: 60 },
  /** One address, company logos: one long list shows many. */
  LOGO_LIMIT: { limit: 600, period: 60 },
} as const;

/** One address gets this many a day, so that it cannot use the daily rows of everybody. Counted in memory. */
const SEARCHES_A_DAY = 1_200;
const CALLS_A_DAY = 4_000;
const maySearchToday = visitorLimit(SEARCHES_A_DAY);
const mayCallToday = visitorLimit(CALLS_A_DAY);

export const BUSY_TEXT = "Too many requests at this moment. Wait 10 seconds, then send the same request again.";

/** One home or office with IPv6 has many addresses, and they start with the same four groups. */
export function visitorKey(address: string) {
  if (!address.includes(":")) return address;
  const [start, end] = address.toLowerCase().split("::");
  const groups = start ? start.split(":") : [];
  const last = end ? end.split(":") : [];
  while (end !== undefined && groups.length + last.length < 8) groups.push("0");
  return [...groups, ...last].slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

const passes = async (limiter: Limiter | undefined, key: string) => {
  try { return limiter ? (await limiter.limit({ key })).success : true; } catch { return true; }
};

/** True when this visitor may have the answer of this address. A limiter that fails, or no address, stops nobody. */
export async function mayVisit(env: LimitBindings, url: URL, address: string | null) {
  if (!address) return true;
  const key = visitorKey(address);
  if (url.pathname.startsWith("/logo/")) return passes(env.LOGO_LIMIT, key);
  // The requests of an agent, also those that call no tool. The calls count apart (mayCall).
  if (url.pathname === "/api/mcp") return passes(env.VISITOR_LIMIT, `mcp ${key}`);
  if (!isCounted(url.pathname)) return true;
  if (!await passes(env.VISITOR_LIMIT, key)) return false;
  if (!isSearch(url)) return true;
  return await passes(env.SEARCH_LIMIT, key) && await passes(env.ALL_LIMIT, "all") && maySearchToday(key);
}

/** The same for one MCP call. */
export async function mayCall(env: LimitBindings, address: string | null) {
  if (!address) return true;
  const key = visitorKey(address);
  return await passes(env.AGENT_LIMIT, key) && await passes(env.ALL_LIMIT, "all") && mayCallToday(key);
}

/** Searches, lists and exports: all that stops before the pages of one job or company do. */
export function isSearch(url: URL) {
  // The data of a long page, asked under a new name each time.
  if (/^\/(?:postings|companies|raises)?\.rsc$/.test(url.pathname) && url.searchParams.get("_rsc")) return true;
  const rows = rowLimit(url);
  return rows === ROWS_A_DAY.search || rows === ROWS_A_DAY.jobs;
}

/** Pictures and fixed texts do not search the database. A removal request has its own limits and must work in a crowd. MCP counts each call itself (app/api/mcp). */
const NOT_COUNTED = /^\/(?:api\/internal\/|api\/mcp$|api\/removal$|removal$|logo\/|site-shots\/|_|assets\/|skill\.md$|llms\.txt$|robots\.txt$|agent-policy\.json$)/;
export const isCounted = (path: string) => !NOT_COUNTED.test(path);

/** The largest text that a visitor may send: 20 MCP calls with long questions fit in it. */
const MAX_BODY = 200_000;

/** The same request with its text read, or null when the text is too long. It stops to read there. */
export async function withShortBody(request: Request): Promise<Request | null> {
  if (!request.body) return request;
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(next.value);
  }
  return new Request(request.url, { method: request.method, headers: request.headers, body: await new Blob(parts as BlobPart[]).arrayBuffer(), redirect: "manual" });
}
