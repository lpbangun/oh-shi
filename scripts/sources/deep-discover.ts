/**
 * Daily second pass for companies the Worker's first pass could not place
 * (discovery_queue outcome no_ats_detected / unsupported). Runs the source
 * registry (free JSON routes first, browser last, paid only with SOURCE_PAID=1)
 * and posts what it found to /api/internal/discovery/headless-results, where
 * the Worker re-derives and re-verifies every board before anything goes live.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN
 * Optional: DEEP_LIMIT (150), DEEP_CONCURRENCY (4), DEEP_DEADLINE_MIN (50),
 *   DEEP_DRY_RUN=1, and the registry flags (SOURCE_ADAPTERS, SOURCE_ADAPTERS_OFF,
 *   SOURCE_PAID, SOURCE_BUDGET_USD, HEADLESS_CHANNEL / HEADLESS_EXECUTABLE).
 * Paid page reader (last step): SOURCE_PAID=1 and SOURCE_PAGE_READER=1, TREG_TOKEN,
 *   PAID_MONTHLY_CAP_USD / TREG_MONTHLY_CAP_USD / PAID_STEPS_OFF. Calls go through
 *   tregCall: the "page-reader" step in TREG_STEPS caps it at $0.50 a month, and
 *   each cent goes to the radar spend ledger.
 *
 * Order: free finders for every company, then a slow retry of the ones that
 * hit a 429, then the paid finders only for companies still not placed.
 */
import { resolveCompany, type ResolveResult } from "../../lib/sources/registry";
import { tregConfigFromEnv } from "../../lib/radar/treg";
import { openRunLedger, type RunLedger } from "../radar/ledger";
import { loadYcDirectory, makeContext, nodeAdapters, pool, retryRateLimited, summary, ycIdentity } from "./shared";

type QueueItem = { domain: string; companyName: string; websiteUrl: string; careersUrl: string | null };

async function main() {
  const baseUrl = (process.env.OH_SHI_BASE_URL || "").replace(/\/$/, "");
  const token = process.env.OH_SHI_INGEST_TOKEN || "";
  if (!baseUrl || !token) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");
  const limit = Math.max(1, Number(process.env.DEEP_LIMIT) || 150);
  const deadline = Date.now() + (Number(process.env.DEEP_DEADLINE_MIN) || 50) * 60_000;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const queueResponse = await fetch(`${baseUrl}/api/internal/discovery/headless-queue?limit=${limit}`, {
    headers, signal: AbortSignal.timeout(60_000),
  });
  if (!queueResponse.ok) throw new Error(`headless-queue -> HTTP ${queueResponse.status}: ${(await queueResponse.text()).slice(0, 300)}`);
  const { rows } = await queueResponse.json() as { rows: QueueItem[] };

  const ycByDomain = new Map<string, string>();
  try {
    for (const company of await loadYcDirectory()) {
      const identity = ycIdentity(company);
      if (identity?.ycSlug) ycByDomain.set(identity.domain, identity.ycSlug);
    }
  } catch (error) {
    console.warn(`yc-oss unavailable, YC route skipped: ${(error as Error).message}`);
  }

  const { adapters, close } = nodeAdapters();
  const free = adapters.filter((adapter) => adapter.tier === "free");
  const paid = adapters.filter((adapter) => adapter.tier === "paid");
  const context = makeContext();
  const runId = process.env.GITHUB_RUN_ID || new Date().toISOString();
  let ledger: RunLedger | null = null;
  const tregConfig = tregConfigFromEnv(process.env);
  if (paid.length && tregConfig) {
    ledger = await openRunLedger({ runKey: `deep-discover:${runId}`, env: process.env });
    context.treg = { config: tregConfig, ledger };
    console.log(`paid calls this month: $${(await ledger.spentTotal()).toFixed(4)} of $${ledger.totalCapUsd} shared cap; run cap $${context.spend.capUsd}`);
  }
  console.log(`queue=${rows.length} adapters=${adapters.map((adapter) => adapter.id).join(",")}`);
  const results: ResolveResult[] = [];
  try {
    await pool(rows, Number(process.env.DEEP_CONCURRENCY) || 4, async (row) => {
      if (Date.now() > deadline) return;
      const result = await resolveCompany({
        name: row.companyName,
        domain: row.domain,
        websiteUrl: row.websiteUrl,
        careersUrl: row.careersUrl,
        ycSlug: ycByDomain.get(row.domain) || null,
      }, free, context, "first");
      results.push(result);
      console.log(`${row.domain}: ${result.board ? `${result.foundBy} -> ${result.board.provider}:${result.board.boardId} (${result.board.jobs})` : result.structuredUrl ? "json-ld" : "nothing"}`);
    });
    const slow = await retryRateLimited(results, free.filter((adapter) => adapter.id !== "render"), context, deadline + 3 * 60_000);
    console.log(`rate-limit retry: tried=${slow.tried} recovered=${slow.recovered}`);
    // Paid finders last, one company at a time, only where every free step failed.
    for (const result of paid.length ? results.filter((item) => !item.board && !item.structuredUrl) : []) {
      if (Date.now() > deadline + 5 * 60_000 || context.spend.usd >= context.spend.capUsd) break;
      const again = await resolveCompany(result.company, paid, context, "first");
      result.runs.push(...again.runs);
      if (again.board) Object.assign(result, { board: again.board, foundBy: again.foundBy, evidenceUrls: again.evidenceUrls });
      console.log(`${result.company.domain}: paid=${again.board ? `${again.foundBy} -> ${again.board.provider}:${again.board.boardId}` : again.runs.map((run) => run.note || run.error).join("; ")}`);
    }
  } finally {
    await close();
  }

  const outcomes: Record<string, number> = {};
  if (process.env.DEEP_DRY_RUN !== "1") {
    const payload = results.map((result) => ({
      domain: result.company.domain,
      // A verified board alone, so unrelated links cannot make it "ambiguous".
      evidenceUrls: result.board ? [result.board.careersUrl] : result.evidenceUrls,
      structuredUrl: result.board ? null : result.structuredUrl,
      pages: [],
      error: result.board || result.structuredUrl ? null
        : result.runs.map((run) => `${run.adapter}:${run.error || run.note || "-"}`).join("; ").slice(0, 290),
    }));
    for (let index = 0; index < payload.length; index += 10) {
      const response = await fetch(`${baseUrl}/api/internal/discovery/headless-results`, {
        method: "POST", headers, body: JSON.stringify({ results: payload.slice(index, index + 10) }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`headless-results -> HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      const { outcomes: batch } = await response.json() as { outcomes: Array<{ outcome: string }> };
      for (const { outcome } of batch) outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    }
  }
  if (ledger && process.env.DEEP_DRY_RUN !== "1") {
    await ledger.save().catch((error) => console.warn(`spend save failed: ${(error as Error).message}`));
  }
  // treg-job-index calls Treg with a plain fetch (off by default); record its cost under its own run key.
  const indexRuns = results.flatMap((result) => result.runs).filter((run) => run.adapter === "treg-job-index" && run.costUsd > 0);
  if (indexRuns.length && process.env.DEEP_DRY_RUN !== "1") {
    const response = await fetch(`${baseUrl}/api/internal/radar/import`, {
      method: "POST", headers,
      body: JSON.stringify({ kind: "spend", run_key: `deep-discover-job-index:${runId}`, records: [{
        kind: "treg", provider: "treg.companies.jobs.search",
        usd: indexRuns.reduce((sum, run) => sum + run.costUsd, 0), units: indexRuns.length,
      }] }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) console.warn(`spend record failed: HTTP ${response.status}`);
  }
  const byAdapter: Record<string, number> = {};
  for (const result of results) if (result.foundBy) byAdapter[result.foundBy] = (byAdapter[result.foundBy] || 0) + 1;
  summary(`deep-discover: checked=${results.length}/${rows.length} found=${results.filter((result) => result.board).length} ` +
    `byAdapter=${JSON.stringify(byAdapter)} workerOutcomes=${JSON.stringify(outcomes)} paidSpend=$${context.spend.usd.toFixed(5)}`);
}

// Exit explicitly: a leftover browser process or socket must not hold the job open.
main().then(() => process.exit(process.exitCode ?? 0), (error) => { console.error(error); process.exit(1); });
