import {
  REFRESH_CONTRACT_VERSION,
  runVersionedRefresh,
  preflightRefresh,
  shouldContinueDrain,
  verifiedCoverageTimestamp,
} from "../lib/refresh-client.mjs";
import { ownJob } from "./own-job.mjs";

const baseUrlValue = process.env.OH_SHI_BASE_URL?.trim();
const ingestToken = process.env.OH_SHI_INGEST_TOKEN?.trim();

if (!baseUrlValue) {
  throw new Error("Preflight failed: repository variable OH_SHI_BASE_URL is not configured.");
}
if (!ingestToken) {
  throw new Error("Preflight failed: repository secret OH_SHI_INGEST_TOKEN is not configured.");
}

const baseUrl = new URL(baseUrlValue);
if (baseUrl.protocol !== "https:") {
  throw new Error("Preflight failed: OH_SHI_BASE_URL must use HTTPS.");
}
if (baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
  throw new Error("Preflight failed: OH_SHI_BASE_URL must be a plain deployment origin.");
}
baseUrl.pathname = baseUrl.pathname.replace(/\/+$/, "");

const startedAt = Date.now();
const runKey = process.env.OH_SHI_RUN_KEY?.trim() ||
  (process.env.GITHUB_RUN_ID
    ? `github-${process.env.GITHUB_RUN_ID}`
    : `manual-${startedAt}-${crypto.randomUUID()}`);
const headers = {
  Authorization: `Bearer ${ingestToken}`,
  "User-Agent": `OH-SHI-GitHub-Refresh/${REFRESH_CONTRACT_VERSION}`,
};

async function fetchWithTimeout(url, init = {}, timeoutMs = 60_000) {
  return fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

// The initial call uses the Worker's default batch size.
const DISCOVERY_FIRST_BATCH = 10;

const requestOptions = {
  attempts: 3,
  fetchImpl: (url, init) => fetchWithTimeout(url, init, 600_000),
  conflictPollAttempts: 60,
  conflictPollDelayMs: 15_000,
  conflictPollMaxDelayMs: 30_000,
};

// Discovery probes and canonical verification each fit the hosted request
// window independently. Running them as separate idempotent requests prevents
// their combined wall time from being canceled at the platform deadline.
const discoveryUrl = new URL("/api/internal/refresh?phase=discovery", baseUrl);
let discoveryRun = null;
let discoveryError = null;
try {
  discoveryRun = await runVersionedRefresh(
    discoveryUrl,
    headers,
    runKey,
    requestOptions
  );
} catch (error) {
  discoveryError = error;
}

// Drain loop: the first call above also crawls investor portfolios and promotes
// registry domains. Each further call only works the queue, in small batches
// that fit the Worker limits, each under its own idempotency key.
const drainBudgetMs = Number(process.env.OH_SHI_DRAIN_BUDGET_MINUTES || 40) * 60_000;
const drainLimit = Math.min(40, Math.max(1, Number(process.env.OH_SHI_DRAIN_BATCH || 15)));
const drain = { iterations: 0, processed: 0, activated: 0, boards: 0, failures: 0, stop: "not_started" };
if (discoveryRun) {
  drain.processed += discoveryRun.result.discovery.candidates_processed || 0;
  drain.activated += discoveryRun.result.discovery.companies_activated || 0;
  drain.boards += discoveryRun.result.discovery.canonical_boards_detected || 0;
  let lastIterationMs = 0;
  let consecutiveFailures = 0;
  let processed = drain.processed;
  let decision = shouldContinueDrain({
    processed, limit: DISCOVERY_FIRST_BATCH, elapsedMs: Date.now() - startedAt,
    budgetMs: drainBudgetMs, iterations: 0,
  });
  while (decision.continue) {
    const iterationStart = Date.now();
    drain.iterations += 1;
    const url = new URL(
      `/api/internal/refresh?phase=discovery&sources=skip&limit=${drainLimit}&coverage=recent`,
      baseUrl
    );
    try {
      const run = await runVersionedRefresh(url, headers, `${runKey}-drain-${drain.iterations}`, requestOptions);
      const found = run.result.discovery;
      processed = found.candidates_processed || 0;
      drain.processed += processed;
      drain.activated += found.companies_activated || 0;
      drain.boards += found.canonical_boards_detected || 0;
      consecutiveFailures = 0;
      console.log(
        `Drain ${drain.iterations}: ${processed} processed, ${found.canonical_boards_detected} boards, ` +
          `${found.companies_activated} activated (running total ${drain.processed}).`
      );
    } catch (error) {
      drain.failures += 1;
      consecutiveFailures += 1;
      console.warn(
        `Drain ${drain.iterations} failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    lastIterationMs = Date.now() - iterationStart;
    decision = shouldContinueDrain({
      processed, limit: drainLimit, elapsedMs: Date.now() - startedAt,
      budgetMs: drainBudgetMs, lastIterationMs, iterations: drain.iterations,
      consecutiveFailures,
    });
  }
  drain.stop = decision.reason;
}

const refreshUrl = new URL("/api/internal/refresh?phase=canonical", baseUrl);
const firstCallAlarms = [];
let canonicalRun;
try {
  canonicalRun = await runVersionedRefresh(refreshUrl, headers, runKey, requestOptions);
} catch (error) {
  // The Worker answers 502 when a call raised an alarm, but it still checked its
  // boards. Dead boards alone (gem 503s, 25-26 Dec 2026) stopped every run after
  // its first 40 boards, so go on; any other alarm still stops the run.
  const body = error?.body;
  const alarms = Array.isArray(body?.canonical?.alarms) ? body.canonical.alarms : [];
  if (!body?.canonical || !Number.isFinite(body.canonical.boards) || !alarms.length ||
      alarms.some((alarm) => alarm.code !== "board_broken")) throw error;
  console.warn(`First canonical call raised only broken-board alarms; board checks go on. ${error.message}`);
  firstCallAlarms.push(...alarms);
  canonicalRun = { preflight: await preflightRefresh(refreshUrl, headers, requestOptions), result: body };
}
if (
  discoveryRun &&
  discoveryRun.preflight.deployed_sha !== canonicalRun.preflight.deployed_sha
) {
  // A deploy during the drain is normal (deploys take ~1 min). The canonical
  // call above already ran on the new code, so keep going: stopping here
  // skipped every extra board call (00:27 UTC run, 24 Dec 2026).
  console.warn(
    `Deployment changed during this run (${discoveryRun.preflight.deployed_sha} -> ` +
      `${canonicalRun.preflight.deployed_sha}); board checks go on with the new deployment.`
  );
}

// Backlog loop: one canonical call checks at most the Worker's per-call cap of
// due boards (40). While a call checks any board, more may be due
// (new boards from discovery, or overdue ones), so call again under a new
// idempotency key, up to OH_SHI_CANONICAL_CALLS calls in all (default 10: 10 x 40 x 6 runs
// = 2,400 checks a day, above the ~1,800 that new and recently raised hot boards need).
const canonicalCallLimit = Math.min(40, Math.max(1, Number(process.env.OH_SHI_CANONICAL_CALLS || 10)));
const extraCanonical = { calls: 0, boards: 0, successful: 0, opened: 0, closed: 0, failures: 0 };
const extraAlarms = [...firstCallAlarms];
const extraRefreshUrl = new URL("/api/internal/refresh?phase=canonical&coverage=recent", baseUrl);
let lastCanonicalBoards = canonicalRun.result.canonical.boards;
// A call can come back short of 40 when one provider's per-call cap is hit
// while more boards are still due, so keep going until a call finds none.
while (lastCanonicalBoards > 0 && extraCanonical.calls + 1 < canonicalCallLimit) {
  extraCanonical.calls += 1;
  try {
    const more = await runVersionedRefresh(
      extraRefreshUrl,
      headers,
      `${runKey}-canonical-${extraCanonical.calls}`,
      requestOptions
    );
    const c = more.result.canonical;
    lastCanonicalBoards = c.boards;
    extraCanonical.boards += c.boards;
    extraCanonical.successful += c.successful_sources;
    extraCanonical.opened += c.opened;
    extraCanonical.closed += c.closed;
    for (const alarm of c.alarms || []) {
      console.error(`Refresh alarm, extra call ${extraCanonical.calls} (${alarm.code}): ${alarm.detail}`);
    }
    console.log(
      `Canonical call ${extraCanonical.calls + 1}: ${c.successful_sources}/${c.boards} boards, ` +
        `${c.opened} opened, ${c.closed} closed.`
    );
  } catch (error) {
    extraCanonical.failures += 1;
    console.warn(
      `Extra canonical call ${extraCanonical.calls} failed: ${error instanceof Error ? error.message : String(error)}`
    );
    // The Worker answers 502 when a call raised an alarm, but it still checked
    // its boards. One dead board (ashby:infinite, 404, 25 Dec 2026) must not
    // stop the other board checks, so count the call and go on.
    const c = error?.body?.canonical;
    if (c && Number.isFinite(c.boards)) {
      lastCanonicalBoards = c.boards;
      extraCanonical.boards += c.boards;
      extraCanonical.successful += c.successful_sources || 0;
      extraCanonical.opened += c.opened || 0;
      extraCanonical.closed += c.closed || 0;
      for (const alarm of c.alarms || []) extraAlarms.push(alarm);
      continue;
    }
    break;
  }
}
// A broken board is reported (and the board backs off) but does not make the
// run red; any other alarm does (for example the canary check).
const redAlarms = extraAlarms.filter((alarm) => alarm.code !== "board_broken");
for (const alarm of extraAlarms) console.error(`Refresh alarm in an extra call (${alarm.code}): ${alarm.detail}`);
if (redAlarms.length) process.exitCode = 1;

// Search by meaning: each canonical call above reads up to 200 new jobs. After a
// large import more are left, so go on until none is left or today's free
// allowance is used (the Worker checks it). Words still find the other jobs.
const vectors = { calls: 0, indexed: 0 };
try {
  while (vectors.calls < 20) {
    vectors.calls += 1;
    const response = await fetchWithTimeout(new URL("/api/internal/job-vectors", baseUrl), {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ limit: 500 }),
    }, 300_000);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const step = await response.json();
    vectors.indexed += step.indexed;
    if (!step.indexed || !step.not_indexed_yet || step.stopped) {
      console.log(`Search by meaning: ${vectors.indexed} more jobs read, ${step.not_indexed_yet} left` +
        `${step.stopped ? " (today's free allowance is used)" : ""}.`);
      break;
    }
  }
} catch (error) {
  console.warn(`Search by meaning: reading new jobs stopped: ${error instanceof Error ? error.message : String(error)}`);
}

const preflight = canonicalRun.preflight;
const result = {
  ...canonicalRun.result,
  discovery: discoveryRun?.result.discovery || canonicalRun.result.discovery,
  source_receipts: {
    ...canonicalRun.result.source_receipts,
    discovery: discoveryRun?.result.source_receipts.discovery || [],
  },
};

if (discoveryError) {
  console.warn(
    `Discovery phase failed before producing a receipt: ${
      discoveryError instanceof Error ? discoveryError.message : String(discoveryError)
    }. Canonical verification continued independently.`
  );
}

async function verifyFreshness(refreshedAt) {
  let lastReason = "No response received.";
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      const url = new URL("/api/v1/coverage", baseUrl);
      const response = await fetchWithTimeout(url, {
        headers: {
          "Cache-Control": "no-cache",
          ...ownJob(),
          "User-Agent": `OH-SHI-GitHub-Refresh/${REFRESH_CONTRACT_VERSION}`,
        },
      });
      if (!response.ok) {
        lastReason = `coverage endpoint returned HTTP ${response.status}`;
      } else {
        const payload = await response.json();
        const observedRefresh = verifiedCoverageTimestamp(payload, refreshedAt);
        if (observedRefresh) return observedRefresh;
        lastReason = `lastCanonicalRefresh was ${String(observedRefresh || "missing")}`;
      }
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
    if (attempt < 6) await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  throw new Error(
    `Post-refresh freshness check failed after refresh ${refreshedAt}: ${lastReason}.`
  );
}

// Under the per-board schedule a run can find no board due; then no board's
// last_successful_at moves and there is no new refresh time to confirm.
const verifiedRefresh = result.canonical.boards > 0
  ? await verifyFreshness(result.canonical.refreshed_at)
  : "no boards were due this run";
const discoveryCounts = result.discovery.source_counts;
console.log(
  `Contract ${preflight.contract_version} at ${preflight.deployed_sha}; run ${result.run_key}.`
);
console.log(
  `Discovery sources: ${discoveryCounts.configured} configured, ` +
    `${discoveryCounts.fetched} fetched, ${discoveryCounts.manual} manual, ` +
    `${discoveryCounts.blocked} blocked, ${discoveryCounts.failed} failed, ` +
    `${discoveryCounts.completed} completed.`
);
console.log(
  `Discovery drain: ${drain.processed} candidates processed over ${drain.iterations + 1} calls, ` +
    `${drain.boards} boards detected, ${drain.activated} companies activated, ` +
    `${drain.failures} failed calls; stopped: ${drain.stop}.`
);
console.log(
  `Refresh verified ${result.canonical.successful_sources}/${result.canonical.boards} boards, ` +
    `${result.canonical.verified} roles checked, ${result.canonical.opened} opened, ` +
    `${result.canonical.closed} closed; coverage confirms ${verifiedRefresh}.`
);
if (extraCanonical.calls) {
  console.log(
    `Backlog: ${extraCanonical.calls} extra canonical calls checked ${extraCanonical.successful}/${extraCanonical.boards} more boards, ` +
      `${extraCanonical.opened} opened, ${extraCanonical.closed} closed, ${extraCanonical.failures} failed calls.`
  );
}
console.log(
  `Coverage: ${result.coverage.activeCompanies} companies with verified-open jobs; ` +
    `${result.coverage.companiesAddedLast1Day} companies added in 1d, ` +
    `${result.coverage.companiesAddedLast7Days} in 7d, ` +
    `${result.coverage.jobsAddedLast24Hours} jobs added in 24h.`
);
for (const alarm of result.canonical.alarms || []) {
  console.error(`Refresh alarm (${alarm.code}): ${alarm.detail}`);
}
for (const source of result.source_receipts.canonical.filter((item) => item.status === "failed")) {
  console.warn(
    `Canonical source failure: ${source.provider}/${source.sourceId} (${source.error || "unknown error"}).`
  );
}
for (const source of result.source_receipts.discovery.filter((item) => item.status === "failed")) {
  console.warn(`Discovery source failure: ${source.source_id} (${source.error || "unknown error"}).`);
}
if (result.coverage.companyGrowthWarning) {
  console.warn(
    `Company growth warning: ${result.coverage.pendingStartupDomains} pending registry domains and ` +
      `${result.coverage.consecutiveDaysWithoutCompanyGrowth} consecutive days without company growth.`
  );
}
