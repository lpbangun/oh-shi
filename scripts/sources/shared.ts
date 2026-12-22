import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { registrableDomain } from "../../lib/domain-registry";
import { YC_DIRECTORY_URL } from "../../lib/startup-directory";
import type { CompanyIdentity, SourceAdapter, SourceContext } from "../../lib/sources/registry";
import { WEB_ADAPTERS } from "../../lib/sources/adapters";
import { enabledAdapters, failedOnRateLimit, resolveCompany, type ResolveResult } from "../../lib/sources/registry";
import { createRenderAdapter } from "./render-adapter";

export type YcCompany = {
  name: string; slug?: string; website?: string; status?: string; batch?: string;
  isHiring?: boolean; regions?: string[];
};

export async function loadYcDirectory() {
  const response = await fetch(YC_DIRECTORY_URL, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`yc-oss HTTP ${response.status}`);
  return await response.json() as YcCompany[];
}

export function ycIdentity(company: YcCompany): CompanyIdentity | null {
  if (!company.website) return null;
  let website: URL;
  try { website = new URL(company.website.replace(/^http:/i, "https:")); } catch { return null; }
  const domain = registrableDomain(website.hostname);
  if (!domain) return null;
  return { name: company.name, domain, websiteUrl: website.href, ycSlug: company.slug || null };
}

/** Same pool and seed as scripts/radar/coverage-audit.ts so numbers compare. */
export function ycSample(all: YcCompany[], size: number) {
  const pool = all.filter((company) => (company.status || "").toLowerCase() === "active" && company.website &&
    Number(String(company.batch || "").match(/(\d{2})$/)?.[1]) >= 22 &&
    (company.regions || []).some((region) => /united states|america|canada|remote/i.test(region)));
  const hiring = pool.filter((company) => company.isHiring);
  let seed = 12_345;
  return [...(hiring.length >= size ? hiring : pool)]
    .sort(() => { seed = (seed * 1_103_515_245 + 12_345) >>> 0; return (seed % 3) - 1; })
    .slice(0, size);
}

export function makeContext(env = process.env): SourceContext {
  return {
    fetcher: fetch,
    env,
    spend: { usd: 0, capUsd: Number(env.SOURCE_BUDGET_USD) || 0.5 },
  };
}

/** Web adapters plus the browser renderer, filtered by env flags. Free ones first, paid ones last. */
export function nodeAdapters(env = process.env) {
  const render = createRenderAdapter(env);
  const all = [...WEB_ADAPTERS, render.adapter];
  const ordered = [...all.filter((adapter) => adapter.tier === "free"), ...all.filter((adapter) => adapter.tier === "paid")];
  const adapters: SourceAdapter[] = enabledAdapters(ordered, env, "node");
  return { adapters, close: render.close };
}

export async function pool<T, R>(items: T[], concurrency: number, work: (item: T, index: number) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index], index);
    }
  }));
  return results;
}

export function writeReport(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

export function summary(markdown: string) {
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

export const pct = (part: number, whole: number) => whole ? `${((part / whole) * 100).toFixed(1)}%` : "-";

/**
 * Second, slower pass for companies whose only failure was a 429 (mostly
 * ycombinator.com). One company at a time; only the adapters that hit the
 * limit run again, and their new runs replace the old ones. Free.
 */
export async function retryRateLimited(
  results: ResolveResult[],
  adapters: SourceAdapter[],
  context: SourceContext,
  deadline: number
) {
  const todo = results.filter(failedOnRateLimit);
  let recovered = 0;
  for (const result of todo) {
    if (Date.now() > deadline) break;
    const limited = new Set(result.runs
      .filter((run) => / HTTP 429\b/.test(`${run.error || ""} ${run.note || ""}`) ||
        (run.adapter === "yc-jobs" && /timed out/.test(run.error || "")))
      .map((run) => run.adapter));
    const again = adapters.filter((adapter) => limited.has(adapter.id));
    if (!again.length) continue;
    const retried = await resolveCompany(result.company, again, context, "first");
    result.runs = [...result.runs.filter((run) => !limited.has(run.adapter)), ...retried.runs];
    if (retried.board) {
      result.board = retried.board;
      result.foundBy = retried.foundBy;
      result.evidenceUrls = retried.evidenceUrls;
      recovered += 1;
    }
    result.structuredUrl ||= retried.structuredUrl;
  }
  return { tried: todo.length, recovered };
}

/**
 * Month-to-date spend of one paid provider, from the radar spend ledger.
 * Unknown spend counts as the cap reached, so a failed lookup never overspends.
 */
export async function monthSpentUsd(baseUrl: string, token: string, provider: string) {
  try {
    const response = await fetch(`${baseUrl}/api/internal/radar/context?part=spend`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json() as { byProvider?: Array<{ provider: string; usd: number }> };
    return (body.byProvider || []).filter((row) => row.provider === provider).reduce((sum, row) => sum + row.usd, 0);
  } catch (error) {
    console.warn(`spend lookup failed, paid finders off this run: ${(error as Error).message}`);
    return Number.POSITIVE_INFINITY;
  }
}

/** Run budget for the paid page reader: what is left of its monthly cap, never more than the run cap. */
export function pageReaderRunCap(runCapUsd: number, monthlyCapUsd: number, spentThisMonthUsd: number) {
  return Math.max(0, Math.min(runCapUsd, monthlyCapUsd - spentThisMonthUsd));
}
