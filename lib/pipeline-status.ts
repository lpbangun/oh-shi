import type { RefreshAlarm } from "./refresh-alarms";
import { SCHEDULED_PROVIDERS } from "./refresh-schedule-store";
import type { AtsProvider } from "./source-registry";

// Public, read-only pipeline status: per-board schedule, per-company
// discovery status, and the last refresh run with its alarms. Kept free of the
// Worker runtime import so it can be tested on local D1.

/**
 * A deliberately broken canary for testing alarms without touching real
 * data. While switched on, every refresh also fetches this board, which does
 * not exist, so the run must turn red with a canary_failed alarm. It switches
 * itself off after TEST_CANARY_TTL_HOURS.
 */
export const TEST_CANARY = { provider: "greenhouse" as AtsProvider, boardId: "ohshi-test-canary-broken" };
export const TEST_CANARY_TTL_HOURS = 24;

async function ensureAppMeta(database: D1Database) {
  await database.prepare(
    "CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
  ).run();
}

export async function readMeta(database: D1Database, key: string) {
  await ensureAppMeta(database);
  return (await database.prepare("SELECT value FROM app_meta WHERE key=?")
    .bind(key).first<{ value: string }>())?.value ?? null;
}

export async function writeMeta(database: D1Database, key: string, value: string) {
  await ensureAppMeta(database);
  await database.prepare(`INSERT INTO app_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(key, value).run();
}

export type TestCanaryState = { broken: boolean; until: string | null };

export async function getTestCanary(database: D1Database, now: string): Promise<TestCanaryState> {
  const until = await readMeta(database, "test_canary_broken_until");
  if (!until || Date.parse(until) <= Date.parse(now)) return { broken: false, until: null };
  return { broken: true, until };
}

export async function setTestCanary(database: D1Database, broken: boolean, now: string) {
  const until = broken
    ? new Date(Date.parse(now) + TEST_CANARY_TTL_HOURS * 3_600_000).toISOString()
    : "";
  await writeMeta(database, "test_canary_broken_until", until);
  return getTestCanary(database, now);
}

export type LastRefreshRun = {
  runId: string;
  finishedAt: string;
  status: string;
  boardsChecked: number;
  successful: number;
  unchanged: number;
  failed: number;
  quarantined: number;
  opened: number;
  closed: number;
  alarms: RefreshAlarm[];
};

export async function recordLastRefreshRun(database: D1Database, run: LastRefreshRun) {
  await writeMeta(database, "last_canonical_run", JSON.stringify(run));
}

export async function getLastRefreshRun(database: D1Database): Promise<LastRefreshRun | null> {
  const value = await readMeta(database, "last_canonical_run");
  if (!value) return null;
  try {
    return JSON.parse(value) as LastRefreshRun;
  } catch {
    return null;
  }
}

const TIMER_KEY = /^cron-(boards|discovery)-\d+$/;

export type RefreshStarter = "boards" | "discovery" | "github";
export const readTimer = (database: D1Database, starter: RefreshStarter) => readMeta(database, `timer:${starter}`);

/**
 * Keeps the time of each starter apart: the Worker's own timer and GitHub check the same
 * boards, so one would hide that the other stopped.
 */
export async function recordTimerRun(database: D1Database, runKey: string, now: string) {
  await writeMeta(database, `timer:${TIMER_KEY.exec(runKey)?.[1] ?? "github"}`, now);
}

export async function lastTimerRuns(database: D1Database) {
  return { boards: await readTimer(database, "boards"), discovery: await readTimer(database, "discovery") };
}

export const KEEP_REFRESH_RUNS_DAYS = 30;
/**
 * A finished run keeps its whole answer (up to 16 KB), only so that the same call can be
 * repeated. About 490 come in each day; each board check deletes at most 50 old ones.
 * It looks only at the oldest rows, because the table has no index on the time.
 */
export async function forgetOldRefreshRuns(database: D1Database, now: string) {
  const before = new Date(Date.parse(now) - KEEP_REFRESH_RUNS_DAYS * 86_400_000).toISOString();
  const result = await database.prepare(`DELETE FROM refresh_runs WHERE requested_at < ?
    AND rowid IN (SELECT rowid FROM refresh_runs ORDER BY rowid LIMIT 50)`).bind(before).run();
  return Number(result.meta.changes || 0);
}

export type PublicBoard = {
  sourceId: string;
  companyId: string;
  provider: string;
  boardId: string;
  enabled: boolean;
  status: string;
  checkTier: string | null;
  lastCheckedAt: string | null;
  lastSuccessfulAt: string | null;
  lastChangedAt: string | null;
  nextCheckAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  /** Open observations from this board, even when another source keeps the job open. */
  openJobCount: number;
  scheduled: boolean;
};

/** All boards, or only those of these companies. */
export async function listPublicBoards(database: D1Database, companyIds?: string[]): Promise<PublicBoard[]> {
  const scheduled = new Set<string>(SCHEDULED_PROVIDERS);
  const statement = database.prepare(`SELECT s.id AS sourceId, s.company_id AS companyId,
    s.provider, s.board_id AS boardId, s.enabled, s.discovery_status AS status,
    s.check_tier AS checkTier, s.last_attempted_at AS lastCheckedAt,
    s.last_successful_at AS lastSuccessfulAt, s.last_changed_at AS lastChangedAt,
    s.next_check_at AS nextCheckAt, s.consecutive_failures AS consecutiveFailures,
    s.last_error AS lastError,
    (SELECT COUNT(*) FROM job_observations o
      WHERE o.provider=s.provider AND o.source_id=s.id AND o.status='verified_open') AS openJobCount
    FROM company_sources s${companyIds ? " WHERE s.company_id IN (SELECT value FROM json_each(?))" : ""}
    ORDER BY s.company_id, s.id`);
  const rows = await (companyIds ? statement.bind(JSON.stringify(companyIds)) : statement).all<Omit<PublicBoard, "enabled" | "scheduled" | "openJobCount"> & {
      enabled: number;
      openJobCount: number;
    }>();
  return rows.results.map((row) => ({
    ...row,
    enabled: Number(row.enabled) === 1,
    consecutiveFailures: Number(row.consecutiveFailures || 0),
    lastError: row.lastError ? row.lastError.slice(0, 300) : null,
    openJobCount: Number(row.openJobCount || 0),
    scheduled: scheduled.has(row.provider),
  }));
}

export type CompanyDiscoveryStatus =
  | "board_active"      // at least one enabled board checked successfully
  | "board_failing"     // boards exist but the last 2+ checks failed
  | "board_quarantined" // held back for review after a suspicious snapshot
  | "board_pending"     // a board is known but not yet checked
  | "no_board";         // no job board known for this company

/** One status per company, derived from its boards. */
export function deriveDiscoveryStatus(boards: PublicBoard[]): CompanyDiscoveryStatus {
  const enabled = boards.filter((board) => board.enabled);
  if (!enabled.length) return "no_board";
  if (enabled.some((board) => board.lastSuccessfulAt && board.consecutiveFailures < 2 &&
    board.status !== "quarantined")) return "board_active";
  if (enabled.some((board) => board.status === "quarantined" ||
    board.status === "applying_quarantine")) return "board_quarantined";
  if (enabled.some((board) => board.consecutiveFailures >= 2)) return "board_failing";
  return "board_pending";
}

export async function companyDiscoveryStatuses(database: D1Database, companyIds?: string[]) {
  const boards = await listPublicBoards(database, companyIds);
  const byCompany = new Map<string, PublicBoard[]>();
  for (const board of boards) {
    byCompany.set(board.companyId, [...(byCompany.get(board.companyId) || []), board]);
  }
  return { boards, byCompany };
}
