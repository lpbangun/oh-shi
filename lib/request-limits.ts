/**
 * Limits for requests that need the database. A stored answer never gets here.
 * Cloudflare counts in each of its places apart, and does not count exactly, so
 * these stop a robot or a sudden crowd; they are not a limit on cost.
 */
export type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };
export type LimitBindings = { VISITOR_LIMIT?: Limiter; AGENT_LIMIT?: Limiter; ALL_LIMIT?: Limiter };

/** The numbers go into the deploy through vite.config.ts. */
export const LIMITS = {
  /** One address, pages and API. One page view can fetch 10 more pages in advance. */
  VISITOR_LIMIT: { limit: 240, period: 60 },
  /** One address, MCP calls. Higher, because all people who use one chat app can share its addresses. */
  AGENT_LIMIT: { limit: 300, period: 60 },
  /** Everybody in one Cloudflare place together: it keeps the database free for the scheduled jobs. */
  ALL_LIMIT: { limit: 80, period: 10 },
} as const;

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

/**
 * True when the request may go on. No address means that the Worker calls
 * itself, and that call was counted before. A limiter that fails stops nobody.
 */
export async function mayPass(env: LimitBindings, own: "VISITOR_LIMIT" | "AGENT_LIMIT", address: string | null) {
  if (!address) return true;
  const passes = async (limiter: Limiter | undefined, key: string) => {
    try { return limiter ? (await limiter.limit({ key })).success : true; } catch { return true; }
  };
  return await passes(env[own], visitorKey(address)) && await passes(env.ALL_LIMIT, "all");
}

/** Pictures and fixed texts do not search the database. A removal request has its own limits and must work in a crowd. MCP counts each call itself (app/api/mcp). */
const NOT_COUNTED = /^\/(?:api\/internal\/|api\/mcp$|api\/removal$|removal$|logo\/|site-shots\/|_|assets\/|skill\.md$|llms\.txt$|robots\.txt$|agent-policy\.json$)/;
export const isCounted = (path: string) => !NOT_COUNTED.test(path);
