import { env } from "cloudflare:workers";
import {
  type CanonicalCompanySource,
  type SourceRefreshResult as PersistedSourceRefreshResult,
} from "./canonical-refresh-store";
import { ensureDatabase } from "./data";
import { GROWTH_WINDOW_DAYS, computeEvidenceConfidence, computeHiringScore } from "./hiring-score";
import { groupSourcesByCompany } from "./ingestion-core";
import { choiceFor, sectorOrChoice } from "./company-fields";
import { checkScheduledSource, selectDueSources } from "./refresh-schedule-store";
import {
  CANARY_BOARDS,
  checkCanaries,
  idleRunAlarms,
  newlyBrokenBoards,
  type RefreshAlarm,
} from "./refresh-alarms";
import { TEST_CANARY, getTestCanary, recordLastRefreshRun } from "./pipeline-status";
import { HostPacer, applyProviderCaps } from "./host-pacer";
import { addYcFallbackSources } from "./board-fallback";

export { TRACKED_BOARDS, isBoardTracked } from "./tracked-boards";
export { retryCanonicalFetch } from "./canonical-fetch-retry";

export type ActiveCompanySource = CanonicalCompanySource;
export type SourceRefreshResult = PersistedSourceRefreshResult;

// Cloudflare Workers permit six simultaneous outbound connections. Using the
// full bounded budget keeps the growing canonical source set inside the
// per-request wall-time limit while each response body is consumed promptly.
export const DEFAULT_REFRESH_CONCURRENCY = 6;
// Upper bound on boards checked in one Worker request, so a backlog (for
// example the first run after this scheduler ships) drains over a few runs.
// Kept small because one request has a per-invocation budget of outbound
// fetches and D1 queries; the live Worker hit "Too many subrequests" when it
// refreshed every board in a single request. 40 boards x 6 runs/day still
// covers ~240 checks a day against ~2 needed per board.
export const DEFAULT_MAX_SOURCES_PER_RUN = 40;

export async function mapBounded<T, R>(
  values: T[],
  concurrency: number,
  work: (value: T) => Promise<R>
) {
  const output = new Array<R>(values.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      output[index] = await work(values[index]);
    }
  });
  await Promise.all(workers);
  return output;
}

async function rescoreCompanies(
  database: D1Database,
  now: string,
  successfulCompanyIds: Set<string>,
  checkedCompanyIds: Set<string>
) {
  // Rescore only companies whose boards were checked this run. Rescoring every
  // company every run read the changes table once per company and rewrote
  // every company row, most of the database's daily read and write budget.
  if (!checkedCompanyIds.size) return 0;
  const windowStart = new Date(Date.parse(now) - GROWTH_WINDOW_DAYS * 86_400_000).toISOString();
  const profiles = await database.prepare(`SELECT id, name, domain, description, industry, stage, founded_year as foundedYear,
    latest_funding_date as latestFundingDate, source_url as sourceUrl, careers_url as careersUrl,
    last_verified_at as lastVerifiedAt FROM companies
    WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...checkedCompanyIds])).all<{
      id: string; name: string; domain: string; description: string; industry: string;
      stage: string; foundedYear: number | null;
      latestFundingDate: string | null; sourceUrl: string; careersUrl: string; lastVerifiedAt: string;
    }>();
  for (const company of profiles.results) {
    const stats = await database.prepare(`SELECT
      SUM(CASE WHEN status='verified_open' THEN 1 ELSE 0 END) AS openCount,
      SUM(CASE WHEN status='verified_open' AND last_verified_at=? THEN 1 ELSE 0 END) AS freshOpen
      FROM jobs WHERE company_id=?`).bind(now, company.id)
      .first<{ openCount: number; freshOpen: number }>();
    const growth = await database.prepare(`SELECT
      SUM(CASE WHEN changes.change_type='job_opened' THEN 1 ELSE 0 END) AS opened90,
      SUM(CASE WHEN changes.change_type='job_closed' THEN 1 ELSE 0 END) AS closed90
      FROM changes JOIN jobs ON jobs.id = changes.entity_id
      WHERE jobs.company_id = ?
        AND changes.occurred_at >= ?
        AND changes.occurred_at <= ?`)
      .bind(company.id, windowStart, now).first<{ opened90: number; closed90: number }>();
    const boardVerified = successfulCompanyIds.has(company.id);
    const lastVerifiedAt = boardVerified ? now : company.lastVerifiedAt;
    const openJobCount = Number(stats?.openCount || 0);
    const hiringScore = computeHiringScore({
      openJobCount, openedLast90: Number(growth?.opened90 || 0),
      closedLast90: Number(growth?.closed90 || 0), stage: company.stage,
      latestFundingDate: company.latestFundingDate, lastVerifiedAt, now,
    });
    const evidenceConfidence = computeEvidenceConfidence({
      openJobCount, freshlyVerifiedOpenCount: Number(stats?.freshOpen || 0),
      boardVerified, foundedYear: company.foundedYear,
      latestFundingDate: company.latestFundingDate, sourceUrl: company.sourceUrl,
      careersUrl: company.careersUrl, lastVerifiedAt, now,
    });
    await database.prepare(`UPDATE companies SET sector=?, open_job_count=?,
      last_verified_at=?, hiring_score=?, evidence_confidence=? WHERE id=?`)
      .bind(sectorOrChoice(company.industry, company, await choiceFor(database, company.id)), openJobCount, lastVerifiedAt,
        hiringScore, evidenceConfidence, company.id).run();
  }
  return profiles.results.length;
}

export async function refreshCanonicalBoards(options: {
  fetcher?: typeof fetch;
  concurrency?: number;
  minimumSuccessRatio?: number;
  maxSources?: number;
  canaries?: ReadonlyArray<{ provider: import("./source-registry").AtsProvider; boardId: string }>;
  database?: D1Database;
  now?: string;
  runId?: string;
} = {}) {
  if (!options.database) await ensureDatabase();
  const database = options.database || env.DB;
  const now = options.now || new Date().toISOString();
  const runId = options.runId || `canonical_${crypto.randomUUID()}`;
  const maxSources = Math.max(1, options.maxSources ?? DEFAULT_MAX_SOURCES_PER_RUN);
  // Over-select, then cap rate-limited providers so their excess does not
  // crowd out other boards; the excess stays due for the next run. The window
  // is wide (10x) because a backlog of one capped provider (e.g. 200 new YC
  // boards) otherwise fills it and the call checks far fewer than maxSources.
  const sources = applyProviderCaps(await selectDueSources(database, now, maxSources * 10))
    .slice(0, maxSources);
  const pacer = new HostPacer();
  const groupedResults = await mapBounded(
    groupSourcesByCompany(sources),
    options.concurrency || DEFAULT_REFRESH_CONCURRENCY,
    async (companySources) => {
      const companyResults: SourceRefreshResult[] = [];
      // Alternate sources for one employer must observe each other's committed
      // identity decisions. Concurrency remains bounded across employers.
      for (const source of companySources) {
        companyResults.push(
          await pacer.run(source.provider, () =>
            checkScheduledSource(database, source, now, runId, options.fetcher))
        );
      }
      return companyResults;
    }
  );
  const results = groupedResults.flat();
  const alarms: RefreshAlarm[] = [
    ...(await checkCanaries([
      ...(options.canaries ?? CANARY_BOARDS),
      // The documented test canary, switched on to prove alarms fire.
      ...((await getTestCanary(database, now)).broken ? [TEST_CANARY] : []),
    ], options.fetcher)),
    ...newlyBrokenBoards(sources, results),
    ...(sources.length ? [] : await idleRunAlarms(database, now)),
  ];
  const successful = results.filter((result) => result.status === "success");
  const quarantined = results.filter((result) => result.status === "quarantined");
  const scored = await rescoreCompanies(
    database,
    now,
    new Set(successful.map((item) => item.companyId)),
    new Set(results.map((item) => item.companyId))
  );
  const ratio = sources.length ? successful.length / sources.length : 0;
  const threshold = options.minimumSuccessRatio ?? 0.5;
  const summary = {
    run_id: runId,
    refreshed_at: now,
    boards: sources.length,
    unchanged_sources: results.filter((result) => result.unchanged).length,
    successful_sources: successful.length,
    failed_sources: results.length - successful.length,
    quarantined_sources: quarantined.length,
    partial_success: successful.length > 0 && successful.length < results.length,
    verified: results.reduce((sum, item) => sum + item.verified, 0),
    opened: results.reduce((sum, item) => sum + item.opened, 0),
    closed: results.reduce((sum, item) => sum + item.closed, 0),
    scored,
    success_ratio: ratio,
    required_success_ratio: threshold,
    // Any alarm (broken canary, newly broken board, or a run that checks
    // nothing while the pipeline has stalled) turns the run red.
    alarms,
    // No due boards is a normal, healthy run under the per-board schedule.
    overall_status: alarms.length
      ? "failed"
      : !sources.length
      ? "success"
      : ratio < threshold
      ? "failed"
      : successful.length < sources.length ? "partial_success" : "success",
    sources: results,
  };
  // Companies still showing no open jobs get their YC jobs page as an extra
  // board when the registry knows their YC slug (checked from next run).
  const fallbackSources = await addYcFallbackSources(database, now);
  (summary as typeof summary & { fallback_sources_added: number }).fallback_sources_added =
    fallbackSources.length;
  await recordLastRefreshRun(database, {
    runId,
    finishedAt: new Date().toISOString(),
    status: summary.overall_status,
    boardsChecked: summary.boards,
    successful: summary.successful_sources,
    unchanged: summary.unchanged_sources,
    failed: summary.failed_sources,
    quarantined: summary.quarantined_sources,
    opened: summary.opened,
    closed: summary.closed,
    alarms,
  });
  return summary;
}
