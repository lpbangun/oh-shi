import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { registrableDomain } from "../../lib/domain-registry";
import { YC_DIRECTORY_URL } from "../../lib/startup-directory";
import type { CompanyIdentity, SourceAdapter, SourceContext } from "../../lib/sources/registry";
import { WEB_ADAPTERS } from "../../lib/sources/adapters";
import { enabledAdapters } from "../../lib/sources/registry";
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

/** Web adapters plus the browser renderer (last), filtered by env flags. */
export function nodeAdapters(env = process.env) {
  const render = createRenderAdapter(env);
  const adapters: SourceAdapter[] = enabledAdapters([...WEB_ADAPTERS, render.adapter], env, "node");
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
