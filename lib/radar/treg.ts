/**
 * Server-side Treg client. Uses a scoped org token from TREG_TOKEN (never the
 * MCP connector), sends a per-call USD ceiling, tags every call with a
 * customer meta key so Treg's own daily cap applies, and refuses to call once
 * the month-to-date ledger reaches TREG_MONTHLY_CAP_USD (default 5).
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
 */
import type { SpendLedger } from "./spend";

export type TregConfig = {
  token: string;
  baseUrl: string;
  monthlyCapUsd: number;
  perCallMaxUsd: number;
  customer: string;
};

export const TREG_PRICES: Readonly<Record<string, number>> = {
  "getxapi.x.search.posts": 0.00033,
  "crawl4ai.linkedin.search.jobs": 0.00045,
  "scrapecreators.x.v1-linkedin-company": 0.00188,
  "aviato.companies.funding_rounds": 0.01,
  "blitzapi.companies.enrich": 0.001,
  "branddev.web.scrape": 0.0026,
};

export function tregConfigFromEnv(env: Record<string, string | undefined>): TregConfig | null {
  const token = env.TREG_TOKEN?.trim();
  if (!token) return null;
  const cap = Number(env.TREG_MONTHLY_CAP_USD);
  return {
    token,
    baseUrl: (env.TREG_BASE_URL?.trim() || "https://treg.to").replace(/\/+$/, ""),
    monthlyCapUsd: Number.isFinite(cap) && cap > 0 ? cap : 5,
    perCallMaxUsd: 0.01,
    customer: env.TREG_CUSTOMER?.trim() || "ohshi_radar",
  };
}

export class TregBudgetExceeded extends Error {
  constructor(public spent: number, public cap: number) {
    super("treg_monthly_cap_reached");
  }
}

export class TregCallError extends Error {
  constructor(public status: number, public code: string, public tregRefusal: boolean) {
    super(`treg_call_failed:${code}`);
  }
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
  if (endpointId.startsWith("treg.")) throw new Error("routed_treg_endpoints_are_not_allowed");
  const expected = TREG_PRICES[endpointId] ?? deps.config.perCallMaxUsd;
  const spent = await deps.ledger.spentThisMonth("treg");
  if (spent + expected > deps.config.monthlyCapUsd) {
    throw new TregBudgetExceeded(spent, deps.config.monthlyCapUsd);
  }
  const url = new URL(`${deps.config.baseUrl}/call/${endpointId}`);
  for (const [key, value] of Object.entries(request.query || {})) {
    if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = {
    "X-Treg-Token": deps.config.token,
    "X-Treg-Route-Max-Cost": String(Math.min(deps.config.perCallMaxUsd, Math.max(expected * 3, 0.001))),
    "X-Treg-Meta": `customer=${deps.config.customer}`,
    Accept: "application/json",
  };
  if (request.idempotencyKey) headers["Idempotency-Key"] = request.idempotencyKey;
  if (request.body) headers["Content-Type"] = "application/json";
  const fetcher = deps.fetcher || fetch;
  const response = await fetcher(url, {
    method: request.method,
    headers,
    body: request.body ? JSON.stringify(request.body) : undefined,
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
    try { await response.body?.cancel(); } catch { /* released */ }
    throw new TregCallError(response.status, code, refusal);
  }
  return { data: await response.json() as T, costUsd, callId };
}
