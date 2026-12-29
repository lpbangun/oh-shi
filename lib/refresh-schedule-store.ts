import { retryCanonicalFetch } from "./canonical-fetch-retry";
import {
  persistCanonicalFailure,
  persistCanonicalSource,
  type CanonicalCompanySource,
  type SourceRefreshResult,
} from "./canonical-refresh-store";
import {
  boardContentChanged,
  boardContentHash,
  chooseCheckTier,
  isRateLimitedError,
  nextCheckAfterFailure,
  nextCheckAt,
} from "./refresh-schedule";

// Kept free of the Worker runtime import so the scheduler can be tested
// against a local D1 (evals/refresh-schedule-d1.test.ts).

export const SCHEDULED_PROVIDERS = [
  "ashby", "greenhouse", "lever", "workable", "recruitee", "personio",
  "smartrecruiters", "structured",
  // No "yc": the terms of Y Combinator do not allow our reading of its job pages.
  // Readers in lib/ats-extra.ts. Left out before, so 78 boards were found but
  // never checked (25 Dec 2026: Gem 31, Rippling 26, BambooHR 11, Breezy 10).
  "gem", "rippling", "breezy", "bamboohr",
] as const;

export type ScheduledSource = CanonicalCompanySource & {
  contentHash: string | null;
  lastChangedAt: string | null;
  firstDiscoveredAt: string | null;
  consecutiveFailures: number | null;
  latestFundingDate: string | null;
  // 1 when some job on this board has one clean miss recorded and is waiting
  // for a confirming second miss; such boards must take the full path.
  pendingMisses?: number | null;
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
  // A held-back (quarantined) board is waiting for review; keep it fresh so
  // the review always has a recent snapshot instead of backing off for days.
  if (result.status === "quarantined") {
    await database.prepare(`UPDATE company_sources SET next_check_at=? WHERE id=?`)
      .bind(nextCheckAt("hot", source.id, now), source.id).run();
    return;
  }
  if (result.status !== "success" || !hash) {
    const failures = Number(source.consecutiveFailures || 0) + 1;
    await database.prepare(`UPDATE company_sources SET next_check_at=? WHERE id=?`)
      .bind(nextCheckAfterFailure(failures, source.id, now, isRateLimitedError(result.error)), source.id).run();
    return;
  }
  // A different hash counts as a change and keeps the board hot for a week.
  // The first check under the scheduler has no stored hash; there only opened
  // or closed jobs count, and last_changed_at keeps its backfilled value.
  const changed = result.opened > 0 || result.closed > 0 ||
    boardContentChanged(source.contentHash, hash);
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
    c.latest_funding_date as latestFundingDate,
    EXISTS(SELECT 1 FROM fragile_job_misses m WHERE m.source_id = s.id) as pendingMisses
    FROM company_sources s LEFT JOIN companies c ON c.id = s.company_id
    WHERE s.enabled=1 AND s.provider IN (SELECT value FROM json_each(?))
    AND s.discovery_status!='applying_quarantine'
    AND (s.next_check_at IS NULL OR s.next_check_at <= ?)
    -- Never-scheduled boards first, then the longest overdue; ties go to the
    -- board verified longest ago so stale boards are not starved.
    ORDER BY COALESCE(s.next_check_at, '') ASC,
      COALESCE(s.last_successful_at, '') ASC, s.id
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
    // A job closes only after a confirming second clean miss, so a board
    // with a pending miss takes the full path even when its content is
    // unchanged (otherwise the second miss would never be recorded).
    if (source.contentHash === hash && !source.pendingMisses) {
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
