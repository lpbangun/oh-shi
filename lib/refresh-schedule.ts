import type { NormalizedJob } from "./ats-adapters";

// Board check cadence. Each board is re-checked on its own clock instead of
// every board on every run: busy or recently funded boards often, quiet boards
// rarely. Intervals are hours; the scheduler adds +/-15% jitter per board so
// checks spread across the day instead of bursting at the top of a run.
export const CHECK_TIERS = {
  hot: 8,
  normal: 12,
  quiet: 24,
  // 3 days, not 7: a board read wrong once (Conduct, 20 Dec 2026) hid its jobs
  // for a week. Few boards are dormant, so this costs little.
  dormant: 24 * 3,
} as const;

export type CheckTier = keyof typeof CHECK_TIERS;

const DAY_MS = 86_400_000;
// A recent raise keeps a board hot. 120 days is the starting prior; the lag
// study (phase 6) replaces it with a learned window per industry and stage.
export const RAISE_HOT_WINDOW_DAYS = 120;
export const CHANGE_HOT_WINDOW_DAYS = 7;
export const NEW_BOARD_HOT_WINDOW_DAYS = 14;
export const CHANGE_NORMAL_WINDOW_DAYS = 30;
export const DORMANT_AFTER_DAYS = 90;

function daysSince(value: string | null | undefined, now: number) {
  if (!value) return Number.POSITIVE_INFINITY;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return Number.POSITIVE_INFINITY;
  return (now - time) / DAY_MS;
}

export function chooseCheckTier(input: {
  now: string;
  latestFundingDate?: string | null;
  lastChangedAt?: string | null;
  firstDiscoveredAt?: string | null;
  openJobCount: number;
}): CheckTier {
  const now = Date.parse(input.now);
  const sinceRaise = daysSince(input.latestFundingDate, now);
  const sinceChange = daysSince(input.lastChangedAt, now);
  const sinceDiscovered = daysSince(input.firstDiscoveredAt, now);
  if (
    sinceRaise <= RAISE_HOT_WINDOW_DAYS ||
    sinceChange <= CHANGE_HOT_WINDOW_DAYS ||
    sinceDiscovered <= NEW_BOARD_HOT_WINDOW_DAYS
  ) return "hot";
  if (sinceChange <= CHANGE_NORMAL_WINDOW_DAYS) return "normal";
  // A board we have never seen change is judged by when we found it.
  const quietFor = Number.isFinite(sinceChange) ? sinceChange : sinceDiscovered;
  if (quietFor > DORMANT_AFTER_DAYS) return "dormant";
  if (input.openJobCount === 0 && quietFor > CHANGE_NORMAL_WINDOW_DAYS) return "dormant";
  return "quiet";
}

function fnv1a(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

// Deterministic per board and per check, so tests are stable and two boards
// due at the same moment do not keep landing together.
export function nextCheckAt(tier: CheckTier, sourceId: string, now: string) {
  const base = CHECK_TIERS[tier] * 3_600_000;
  const unit = fnv1a(`${sourceId}|${now}`) / 0xffffffff; // 0..1
  const jitter = (unit * 2 - 1) * 0.15 * base;
  return new Date(Date.parse(now) + base + jitter).toISOString();
}

// After a failed check, retry sooner than a healthy board but back off with
// repeated failures so a dead board stops costing a request every run.
// A 429 means the host throttled us, not that the board is dead, so it never
// backs off past RATE_LIMITED_MAX_HOURS (the old cap parked YC boards for a week).
export const RATE_LIMITED_MAX_HOURS = 12;

export function isRateLimitedError(error: string | null | undefined) {
  return /\b429\b/.test(error || "");
}

/**
 * The provider's own statement that a board no longer exists: an HTTP 404 or
 * 410, or a BambooHR account page for an expired, suspended or unknown
 * account. Plain 401/403, rate limits, other HTML and network faults do not count.
 */
export function isGoneBoardError(error: string | null | undefined) {
  const message = error || "";
  return / returned (404|410)$/.test(message) ||
    /^bamboohr board \S+ account (?:expired|suspended|not found)$/.test(message);
}

export function nextCheckAfterFailure(
  consecutiveFailures: number,
  sourceId: string,
  now: string,
  rateLimited = false
) {
  const cap = rateLimited ? RATE_LIMITED_MAX_HOURS : CHECK_TIERS.dormant;
  const hours = Math.min(cap, 4 * 2 ** Math.max(0, consecutiveFailures - 1));
  const unit = fnv1a(`${sourceId}|fail|${now}`) / 0xffffffff;
  const base = hours * 3_600_000;
  return new Date(Date.parse(now) + base + (unit * 2 - 1) * 0.15 * base).toISOString();
}

// Bump when the reader fills a field differently. Every board is then written
// once more, but that alone does not count as a change by the employer.
export const CONTENT_HASH_VERSION = "v2";

/** True when the employer changed the board since the stored hash. */
export function boardContentChanged(stored: string | null, current: string) {
  return stored !== null && stored !== current &&
    stored.split(":")[0] === current.split(":")[0];
}

// Hash of everything persistCanonicalSource writes for a board. Equal hash
// means nothing on the board changed, so the run can skip every job write.
export function boardContentHash(jobs: NormalizedJob[]) {
  const rows = jobs
    .map((job) => [
      job.externalId,
      job.title,
      job.location,
      job.remoteStatus,
      job.employmentType,
      job.compensation,
      job.canonicalUrl,
      job.publishedAt || "",
      job.roleFamily,
      job.summary,
      job.description || "",
    ].join("\u001f"))
    .sort();
  let hash = 2166136261;
  let hash2 = 5381;
  const joined = rows.join("\u001e");
  for (let index = 0; index < joined.length; index += 1) {
    const code = joined.charCodeAt(index);
    hash ^= code;
    hash = Math.imul(hash, 16777619);
    hash2 = (Math.imul(hash2, 33) + code) | 0;
  }
  return `${CONTENT_HASH_VERSION}:${(hash >>> 0).toString(16).padStart(8, "0")}${(hash2 >>> 0).toString(16).padStart(8, "0")}:${rows.length}`;
}
