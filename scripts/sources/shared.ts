import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { NOT_READ_CHROME_ARGS, withoutNotReadHosts } from "../../lib/not-read-hosts";
import type { SourceAdapter, SourceContext } from "../../lib/sources/registry";
import { WEB_ADAPTERS } from "../../lib/sources/adapters";
import { enabledAdapters, failedOnRateLimit, resolveCompany, type ResolveResult } from "../../lib/sources/registry";
import { createRenderAdapter } from "./render-adapter";

export function makeContext(env = process.env): SourceContext {
  return {
    fetcher: withoutNotReadHosts(),
    env,
    spend: { usd: 0, capUsd: Number(env.SOURCE_BUDGET_USD) || 0.5 },
  };
}

/** Web adapters plus the browser renderer, filtered by env flags. Free ones first, paid ones last. */
export function nodeAdapters(env = process.env, chromeArgs: string[] = NOT_READ_CHROME_ARGS) {
  const render = createRenderAdapter(env, chromeArgs);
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
