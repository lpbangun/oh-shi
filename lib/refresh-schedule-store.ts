import { retryCanonicalFetch } from "./canonical-fetch-retry";
import {
  persistCanonicalFailure,
  persistCanonicalSource,
  type CanonicalCompanySource,
  type SourceRefreshResult,
} from "./canonical-refresh-store";
import {
  boardContentHash,
  chooseCheckTier,
  nextCheckAfterFailure,
  nextCheckAt,
} from "./refresh-schedule";

// Kept free of the Worker runtime import so the scheduler can be tested
// against a local D1 (evals/refresh-schedule-d1.test.ts).

export const SCHEDULED_PROVIDERS = [
  "ashby", "greenhouse", "lever", "workable", "recruitee", "personio",
  "smartrecruiters", "yc", "structured",
] as const;

export type ScheduledSource = CanonicalCompanySource & {
  contentHash: string | null;
  lastChangedAt: string | null;
  firstDiscoveredAt: string | null;
  consecutiveFailures: number | null;
  latestFundingDate: string | null;
};

// An unchanged board costs one row write: its check time and next due time.
async function recordUnchangedCheck(
  database: D1Database,
  source: ScheduledSource,
  observed: number,
  now: string
): Promise<SourceRefreshResult> {
  const tier = chooseCheckTier({
    now,
    latestFundingDate: source.latestFundingDate,
    lastChangedAt: source.lastChangedAt,
    firstDiscoveredAt: source.firstDiscoveredAt,
    openJobCount: observed,
  });
  await database.prepare(`UPDATE company_sources SET last_attempted_at=?,
    last_successful_at=?, last_error=NULL, consecutive_failures=0,
    check_tier=?, next_check_at=? WHERE id=?`)
    .bind(now, now, tier, nextCheckAt(tier, source.id, now), source.id).run();
  return {
    sourceId: source.id,
    companyId: source.companyId,
    provider: source.provider,
    status: "success",
    observed,
    verified: observed,
    opened: 0,
    closed: 0,
    unchanged: true,
  };
}

async function recordScheduledCheck(
  database: D1Database,
  source: ScheduledSource,
  result: SourceRefreshResult,
  hash: string | null,
  observed: number,
  now: string
) {
  if (result.status !== "success" || !hash) {
    const failures = Number(source.consecutiveFailures || 0) + 1;
    await database.prepare(`UPDATE company_sources SET next_check_at=? WHERE id=?`)
      .bind(nextCheckAfterFailure(failures, source.id, now), source.id).run();
    return;
  }
  // A different hash counts as a change and keeps the board hot for a week.
  // The first check under the scheduler has no stored hash; there only opened
  // or closed jobs count, and last_changed_at keeps its backfilled value.
  const changed = result.opened > 0 || result.closed > 0 ||
    (source.contentHash !== null && source.contentHash !== hash);
  const lastChangedAt = changed ? now : source.lastChangedAt;
  const tier = chooseCheckTier({
    now,
    latestFundingDate: source.latestFundingDate,
    lastChangedAt,
    firstDiscoveredAt: source.firstDiscoveredAt,
    openJobCount: observed,
  });
  await database.prepare(`UPDATE company_sources SET content_hash=?, last_changed_at=?,
    check_tier=?, next_check_at=? WHERE id=?`)
    .bind(hash, lastChangedAt, tier, nextCheckAt(tier, source.id, now), source.id).run();
}


// Only boards whose own check time has come, oldest due first. A board never
// checked under the scheduler (next_check_at NULL) is due at once.
export async function selectDueSources(database: D1Database, now: string, limit: number) {
  const result = await database.prepare(`SELECT s.id, s.company_id as companyId,
    s.provider, s.board_id as boardId, s.content_hash as contentHash,
    s.last_changed_at as lastChangedAt, s.first_discovered_at as firstDiscoveredAt,
    s.consecutive_failures as consecutiveFailures,
    c.latest_funding_date as latestFundingDate
    FROM company_sources s LEFT JOIN companies c ON c.id = s.company_id
    WHERE s.enabled=1 AND s.provider IN (SELECT value FROM json_each(?))
    AND s.discovery_status!='applying_quarantine'
    AND (s.next_check_at IS NULL OR s.next_check_at <= ?)
    ORDER BY COALESCE(s.next_check_at, '') ASC, s.id
    LIMIT ?`).bind(JSON.stringify(SCHEDULED_PROVIDERS), now, limit).all<ScheduledSource>();
  return result.results;
}

export async function checkScheduledSource(
  database: D1Database,
  source: ScheduledSource,
  now: string,
  runId: string,
  fetcher?: typeof fetch
): Promise<SourceRefreshResult> {
  const board: CanonicalCompanySource = {
    id: source.id,
    companyId: source.companyId,
    provider: source.provider,
    boardId: source.boardId,
  };
  try {
    const complete = await retryCanonicalFetch(board, fetcher);
    const hash = boardContentHash(complete.jobs);
    // Fragile (structured) boards close jobs only after repeated clean
    // misses, so they run the full path even when unchanged.
    if (source.contentHash === hash && source.provider !== "structured") {
      return await recordUnchangedCheck(database, source, complete.jobs.length, now);
    }
    const result = await persistCanonicalSource(database, board, complete.jobs, now, runId);
    await recordScheduledCheck(database, source, result, hash, complete.jobs.length, now);
    return result;
  } catch (error) {
    const result = await persistCanonicalFailure(database, board, now, runId, error);
    await recordScheduledCheck(database, source, result, null, 0, now);
    return result;
  }
}
