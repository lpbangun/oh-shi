export const DISCOVERY_RETRY_BASE_MS = 6 * 60 * 60 * 1_000;
export const DISCOVERY_RETRY_MAX_MS = 7 * 24 * 60 * 60 * 1_000;
export const DISCOVERY_ACTIVATION_DEFER_MS = 2 * 60 * 60 * 1_000;

export type DiscoveryOutcome =
  | "activated"
  | "ambiguous"
  | "canonical_fetch_failed"
  | "canonical_source_found"
  | "no_ats_detected"
  | "no_us_openings"
  | "probe_blocked"
  | "probe_failed"
  | "unsupported";

/** Evidence must explicitly permit automated access before a candidate is fetched. */
export function discoveryPermissionSql(queueAlias = "q") {
  if (!/^[a-z][a-z0-9_]*$/i.test(queueAlias)) throw new Error("invalid_sql_alias");
  return `EXISTS (
    SELECT 1 FROM startup_domain_evidence permission_evidence
    WHERE permission_evidence.canonical_domain=${queueAlias}.normalized_domain
      AND permission_evidence.permission_status='permitted'
  )`;
}

/**
 * Runnable-candidate predicate. Positional bindings are pipeline version,
 * stale-resolving cutoff, and current time, in that order.
 */
export function discoveryRunnableSql(queueAlias = "q") {
  const permission = discoveryPermissionSql(queueAlias);
  return `(
    (
      ${queueAlias}.status IN ('discovered','canonical_source_found')
      OR (${queueAlias}.status='needs_review'
        AND COALESCE(${queueAlias}.discovery_version, '') <> ?)
      OR (${queueAlias}.status='needs_review'
        AND ${queueAlias}.last_error LIKE '${WORKER_LIMIT_ERROR_PREFIX}%')
      OR (${queueAlias}.status='resolving' AND (
        ${queueAlias}.last_attempted_at IS NULL OR ${queueAlias}.last_attempted_at < ?
      ))
    )
    AND ${permission}
    AND (${queueAlias}.next_attempt_at IS NULL OR ${queueAlias}.next_attempt_at <= ?)
    AND NOT EXISTS (
      SELECT 1 FROM discovery_candidate_reviews active_review
      WHERE active_review.candidate_id=${queueAlias}.id
        AND active_review.status NOT IN ('rejected','activated')
    )
  )`;
}

/**
 * Deterministic queue order: never-attempted candidates first (newest first),
 * then robots-blocked retries that became runnable under a newer pipeline
 * version, then every other retry. Oldest FIFO was burying today's YC/news
 * domains behind thousands of prior `needs_review` misses.
 */
export function discoveryQueueOrderSql(queueAlias = "q") {
  if (!/^[a-z][a-z0-9_]*$/i.test(queueAlias)) throw new Error("invalid_sql_alias");
  return `CASE
    WHEN COALESCE(${queueAlias}.attempt_count, 0) = 0 THEN 0
    WHEN ${queueAlias}.last_outcome = 'probe_blocked' THEN 1
    ELSE 2 END ASC,
    COALESCE(${queueAlias}.attempt_count, 0) ASC,
    ${queueAlias}.first_discovered_at DESC, ${queueAlias}.id DESC`;
}

/** Bounds for the per-request discovery batch used by the drain loop. */
export const DISCOVERY_LIMIT_MIN = 1;
export const DISCOVERY_LIMIT_MAX = 40;

export function parseDiscoveryLimit(value: string | null) {
  if (value === null || value === "") return null;
  if (!/^\d+$/.test(value)) return NaN;
  const parsed = Number(value);
  return parsed >= DISCOVERY_LIMIT_MIN && parsed <= DISCOVERY_LIMIT_MAX ? parsed : NaN;
}

/** Registry promotion: newest evidence first; directory-ranked only as a tie-break. */
export function discoveryPromotionOrderSql(domainsAlias = "domains") {
  if (!/^[a-z][a-z0-9_]*$/i.test(domainsAlias)) throw new Error("invalid_sql_alias");
  return `${domainsAlias}.first_seen_at DESC, directoryRanked DESC, ${domainsAlias}.canonical_domain`;
}

export function isTransientDiscoveryError(error: unknown) {
  if (error instanceof TypeError) return true;
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: unknown; name?: unknown; message?: unknown };
  if (candidate.name === "AbortError" || candidate.name === "TimeoutError") return true;
  if (typeof candidate.status === "number") {
    return candidate.status === 408 || candidate.status === 425 ||
      candidate.status === 429 || candidate.status >= 500;
  }
  return typeof candidate.message === "string" &&
    (/timeout|timed out|abort|network|fetch failed|robots|429|5\d\d/i.test(candidate.message) ||
      isWorkerLimitError(candidate.message));
}

/**
 * Cloudflare's per-invocation cap ("Too many subrequests by single Worker
 * invocation") says nothing about the company: the batch ran out of budget.
 * On the free plan it parked 4,119 registry domains in needs_review.
 */
export const WORKER_LIMIT_ERROR_PREFIX = "Too many subrequests";

export function isWorkerLimitError(message: unknown) {
  return typeof message === "string" && message.startsWith(WORKER_LIMIT_ERROR_PREFIX);
}

export function discoveryRetryAt(
  attemptedAt: string,
  attemptCount: number,
  retryAfterMs: number | null = null
) {
  const exponential = Math.min(
    DISCOVERY_RETRY_MAX_MS,
    DISCOVERY_RETRY_BASE_MS * 2 ** Math.max(0, Math.trunc(attemptCount) - 1)
  );
  const delay = Math.max(exponential, Math.max(0, retryAfterMs || 0));
  return new Date(Date.parse(attemptedAt) + delay).toISOString();
}

export function discoveryActivationDueAt(verifiedAt: string) {
  return new Date(Date.parse(verifiedAt) + DISCOVERY_ACTIVATION_DEFER_MS).toISOString();
}

/**
 * The daily board import named a board for a company that discovery refused before. Without this the old
 * refusal stays for ever: Figure and Kaseya were sent every day and never read again. Binds: domain, then
 * the time 20 hours ago. Rejected companies and boards that another company owns stay out.
 */
export const REQUEUE_IMPORTED_SQL = `UPDATE discovery_queue SET status='discovered', attempt_count=0,
  next_attempt_at=NULL, review_notes='The board import named a board; checked again.'
  WHERE normalized_domain=? AND status IN ('needs_review','unsupported')
    AND COALESCE(last_outcome, '') <> 'board_owned_elsewhere'
    AND COALESCE(last_attempted_at, '') < ?`;
