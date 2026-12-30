/**
 * Server-side Treg client. Uses a scoped org token from TREG_TOKEN (never the
 * MCP connector), sends a per-call USD ceiling, tags every call with a
 * customer meta key so Treg's own daily cap applies, and refuses to call once
 * the month-to-date ledger reaches the step's cap, TREG_MONTHLY_CAP_USD
 * (default 2) or the cap shared by all paid calls (PAID_MONTHLY_CAP_USD).
 * An endpoint must be listed in TREG_STEPS, else the call is refused.
 *
 * Endpoints used, all direct provider ids (never routed `treg.*` ids, which
 * bill each failing provider before a hit):
 * - getxapi.x.search.posts            $0.00033 per call (GET)
 * - crawl4ai.linkedin.search.jobs     $0.00045 per call with rows (POST)
 * - scrapecreators.x.v1-linkedin-company  $0.00188 per call (GET, exact employeeCount)
 * - aviato.companies.funding_rounds   $0.01 per success (GET, optional AVIATO_CONFIRM=on)
 * - blitzapi.companies.enrich         $0.001 per hit (POST, optional HEADCOUNT_PROVIDER=blitz)
 * - branddev.web.scrape               ~$0.0026 per page (POST, Context.dev hosted browser;
 *                                     optional RADAR_PAGE_READER=1, FinSMEs list when its feed is blocked)
 * - crawl4ai.google.serp.news         $0.00014 per call (Google News, no date range)
 * - tinyfish.web.search.news          $0.00099 per success (news search when TINYFISH_API_KEY fails)
 * - fundable.deals.search             $0.06 per row (recall audit; cap 0 until the owner approves)
 *
 * Free steps run before paid steps (AGENTS.md). The only routed ids allowed
 * are `:free` daily allowances, which never bill: once used up, Treg refuses
 * the call instead of routing it to a paid provider.
 * - treg.x.search.posts:free          $0, 200 X searches a day
 * - harvestapi.linkedin.post.search:free  $0, LinkedIn post search with a filter on the author, from the same 200 a day
 * - treg.web.search.news:free         $0, 30 news searches a day
 */
import { paidStepsOff, type SpendLedger } from "./spend";

export type TregConfig = {
  token: string;
  baseUrl: string;
  monthlyCapUsd: number;
  perCallMaxUsd: number;
  customer: string;
  stepsOff: ReadonlySet<string>;
};

/**
 * Every paid Treg endpoint, with its price, its own monthly cap and the step
 * name that PAID_STEPS_OFF accepts. AGENTS.md says what a new row must show.
 */
export const TREG_STEPS: Readonly<Record<string, { step: string; usdPerCall: number; monthlyCapUsd: number }>> = {
  "getxapi.x.search.posts": { step: "x-search", usdPerCall: 0.00033, monthlyCapUsd: 1 },
  // 0.25 for the no-board fallback + 0.20 for Ashby listing dates (owner approved 2026-12-22).
  "crawl4ai.linkedin.search.jobs": { step: "linkedin-jobs", usdPerCall: 0.00045, monthlyCapUsd: 0.45 },
  "scrapecreators.x.v1-linkedin-company": { step: "linkedin-company", usdPerCall: 0.00188, monthlyCapUsd: 0.5 },
  "aviato.companies.funding_rounds": { step: "aviato", usdPerCall: 0.01, monthlyCapUsd: 1 },
  "blitzapi.companies.enrich": { step: "blitz-headcount", usdPerCall: 0.001, monthlyCapUsd: 0.25 },
  // Context.dev page reader. Last finder step for careers pages, and the FinSMEs fallback. Bills 404 pages too.
  "branddev.web.scrape": { step: "page-reader", usdPerCall: 0.0026, monthlyCapUsd: 0.5 },
  // Free daily allowances: no cost, no cap, always tried first.
  "treg.x.search.posts:free": { step: "x-search-free", usdPerCall: 0, monthlyCapUsd: 0 },
  "harvestapi.linkedin.post.search:free": { step: "linkedin-posts-free", usdPerCall: 0, monthlyCapUsd: 0 },
  "treg.web.search.news:free": { step: "news-search-free", usdPerCall: 0, monthlyCapUsd: 0 },
  // Paid news search, only after the own TinyFish key and the free allowance fail.
  // About $0.03 a day if the key stops working; 0 when it works.
  "crawl4ai.google.serp.news": { step: "news-search", usdPerCall: 0.00014, monthlyCapUsd: 0.25 },
  "tinyfish.web.search.news": { step: "news-search", usdPerCall: 0.00099, monthlyCapUsd: 1 },
  // Weekly recall audit ($0.60 a week). Not approved: cap 0 refuses every call.
  "fundable.deals.search": { step: "recall-audit", usdPerCall: 0.06, monthlyCapUsd: 0 },
};

/** A daily free allowance (`:free`): it never bills. */
export const isFreeEndpoint = (endpointId: string) => endpointId.endsWith(":free");

/** Routed `treg.*` ids are refused, except a daily free allowance (`:free`). */
export function allowedEndpoint(endpointId: string) {
  return !endpointId.startsWith("treg.") || isFreeEndpoint(endpointId);
}

export function tregConfigFromEnv(env: Record<string, string | undefined>): TregConfig | null {
  const token = env.TREG_TOKEN?.trim();
  if (!token) return null;
  // Unset GitHub variables arrive as empty strings. 0 means off, not the default.
  const cap = env.TREG_MONTHLY_CAP_USD?.trim() ? Number(env.TREG_MONTHLY_CAP_USD) : Number.NaN;
  return {
    token,
    baseUrl: (env.TREG_BASE_URL?.trim() || "https://treg.to").replace(/\/+$/, ""),
    monthlyCapUsd: Number.isFinite(cap) && cap >= 0 ? cap : 2,
    perCallMaxUsd: 0.01,
    customer: env.TREG_CUSTOMER?.trim() || "ohshi_radar",
    stepsOff: paidStepsOff(env),
  };
}

/** Refused before paying: a cap is reached or the step is switched off. */
export class TregBudgetExceeded extends Error {
  constructor(public spent: number, public cap: number, reason = "treg_monthly_cap_reached") {
    super(reason);
  }
}

export class TregCallError extends Error {
  constructor(public status: number, public code: string, public tregRefusal: boolean, public retryAt: Date | null = null) {
    super(`treg_call_failed:${code}`);
  }
}

/**
 * Free calls also have a limit each hour, shared by the whole team (about 32 on
 * 26 Dec 2026). Treg then answers "used its free calls for this hour. More at
 * 08:00 UTC". This gives that time, or null when the answer names none.
 */
export function freeCallsAgainAt(answer: string, now = new Date()) {
  const match = answer.match(/free calls for this hour\. More at (\d{2}):(\d{2}) UTC/);
  if (!match) return null;
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(match[1]), Number(match[2])));
  return at.getTime() < now.getTime() - 60_000 ? new Date(at.getTime() + 86_400_000) : at;
}

/** Waits for the next hour of free calls when it comes before the deadline. False = do not wait. */
export async function waitForFreeCalls(error: unknown, deadline: number, sleep: (ms: number) => Promise<unknown>, now = Date.now()) {
  const at = error instanceof TregCallError ? error.retryAt?.getTime() : undefined;
  // 20 seconds more, because the two clocks differ.
  if (!at || at + 20_000 > deadline) return false;
  console.log(`Free calls of this hour are used. Waiting until ${new Date(at).toISOString().slice(11, 16)} UTC.`);
  await sleep(Math.max(0, at - now) + 20_000);
  return true;
}

export type TregDeps = {
  config: TregConfig;
  ledger: SpendLedger;
  fetcher?: typeof fetch;
};

export type TregRequest = {
  method: "GET" | "POST";
  query?: Record<string, string | number | undefined>;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
};

export async function tregCall<T = unknown>(
  endpointId: string,
  request: TregRequest,
  deps: TregDeps
): Promise<{ data: T; costUsd: number; callId: string | null }> {
  if (!allowedEndpoint(endpointId)) throw new Error("routed_treg_endpoints_are_not_allowed");
  const paid = TREG_STEPS[endpointId];
  if (!paid) throw new Error(`paid_endpoint_not_registered:${endpointId}`);
  if (deps.config.stepsOff.has(paid.step)) throw new TregBudgetExceeded(0, 0, `paid_step_off:${paid.step}`);
  const expected = paid.usdPerCall;
  const free = isFreeEndpoint(endpointId);
  // A free allowance needs no budget, so a reached cap never blocks it.
  if (!free) for (const [spent, cap, reason] of [
    [await deps.ledger.spentTotal(), deps.ledger.totalCapUsd, "paid_monthly_cap_reached"],
    [await deps.ledger.spentThisMonth("treg"), deps.config.monthlyCapUsd, "treg_monthly_cap_reached"],
    [await deps.ledger.spentOnProvider(endpointId), paid.monthlyCapUsd, `step_monthly_cap_reached:${paid.step}`],
  ] as const) {
    if (spent + expected > cap) throw new TregBudgetExceeded(spent, cap, reason);
  }
  const url = new URL(`${deps.config.baseUrl}/call/${endpointId}`);
  const query = Object.entries(request.query || {}).filter(([, value]) => value !== undefined && value !== "");
  // A routed id takes its input only as a JSON body ("needs exactly one identity variant in
  // the JSON body", 26 Dec 2026). So a routed free call is always a POST, however the caller wrote it.
  // A provider's own free endpoint keeps its method ("is GET: send the fields as query parameters", 30 Dec 2026).
  const routed = endpointId.startsWith("treg.");
  const body = routed ? { ...Object.fromEntries(query), ...request.body } : request.body;
  if (!routed) for (const [key, value] of query) url.searchParams.set(key, String(value));
  const headers: Record<string, string> = {
    "X-Treg-Token": deps.config.token,
    Accept: "application/json",
  };
  // Treg refuses a free call that carries tags: "A free call cannot carry tags: send it
  // without X-Treg-Meta" (400 sponsored_unsupported, laptop test 26 Dec 2026). The tag
  // only matters for Treg's own cap on paid calls.
  if (!free) headers["X-Treg-Meta"] = `customer=${deps.config.customer}`;
  if (!free) headers["X-Treg-Route-Max-Cost"] = String(Math.min(deps.config.perCallMaxUsd, Math.max(expected * 3, 0.001)));
  if (request.idempotencyKey) headers["Idempotency-Key"] = request.idempotencyKey;
  if (body) headers["Content-Type"] = "application/json";
  const fetcher = deps.fetcher || fetch;
  const response = await fetcher(url, {
    method: routed ? "POST" : request.method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(45_000),
  });
  const micro = Number(response.headers.get("x-treg-cost-micro"));
  const costUsd = Number.isFinite(micro) && micro >= 0 ? micro / 1_000_000 : response.ok ? expected : 0;
  if (costUsd > 0) {
    await deps.ledger.record({ kind: "treg", provider: endpointId, usd: costUsd, units: 1 });
  }
  const callId = response.headers.get("x-treg-call-id");
  if (!response.ok) {
    const refusal = response.headers.get("x-treg-error") === "1";
    const code = response.headers.get("x-treg-error-code") || `http_${response.status}`;
    // Keep the first part of Treg's answer: the code alone ("sponsored_unsupported",
    // 25 Dec 2026) did not say why a free call was refused.
    let detail = "";
    try { detail = (await response.text()).replace(/\s+/g, " ").slice(0, 300); } catch { /* no body */ }
    if (detail) console.warn(`Treg ${endpointId} refused (${response.status} ${code}): ${detail}`);
    throw new TregCallError(response.status, code, refusal, freeCallsAgainAt(detail));
  }
  return { data: await response.json() as T, costUsd, callId };
}
