import { retryCanonicalFetch } from "./canonical-fetch-retry";
import type { SourceRefreshResult } from "./canonical-refresh-store";
import { SCHEDULED_PROVIDERS, type ScheduledSource } from "./refresh-schedule-store";
import type { AtsProvider } from "./source-registry";

// Run alarms: conditions that turn a refresh run red even when most boards
// succeeded, so a silent failure cannot hide behind a healthy success ratio.
// Kept free of the Worker runtime import so it can be tested on local D1.

/**
 * Canary boards: large, long-lived public boards on the main ATS feeds. Each
 * run fetches them (read-only, never persisted). If one returns an error or
 * zero jobs, the fetch path for that ATS is broken and the run is red.
 */
export const CANARY_BOARDS: ReadonlyArray<{ provider: AtsProvider; boardId: string }> = [
  { provider: "greenhouse", boardId: "stripe" },
  { provider: "ashby", boardId: "ramp" },
  { provider: "lever", boardId: "palantir" },
];

/** A board that fails this many runs in a row raises an alarm once. */
export const BROKEN_BOARD_FAILURES = 2;
/** With boards configured, at least one must be checked in this window. */
export const STALL_WINDOW_HOURS = 24;

export type RefreshAlarm = {
  code: "canary_failed" | "board_broken" | "no_boards_configured" | "scheduler_stalled";
  detail: string;
};

export async function checkCanaries(
  canaries: ReadonlyArray<{ provider: AtsProvider; boardId: string }>,
  fetcher?: typeof fetch
): Promise<RefreshAlarm[]> {
  const alarms: RefreshAlarm[] = [];
  await Promise.all(canaries.map(async (canary) => {
    try {
      const board = await retryCanonicalFetch(
        { provider: canary.provider, boardId: canary.boardId }, fetcher
      );
      if (!board.jobs.length) {
        alarms.push({
          code: "canary_failed",
          detail: `${canary.provider}:${canary.boardId} returned 0 jobs`,
        });
      }
    } catch (error) {
      alarms.push({
        code: "canary_failed",
        detail: `${canary.provider}:${canary.boardId} failed: ${
          error instanceof Error ? error.message.slice(0, 160) : String(error)
        }`,
      });
    }
  }));
  return alarms.sort((a, b) => a.detail.localeCompare(b.detail));
}

/** Boards that just reached BROKEN_BOARD_FAILURES consecutive failures. */
export function newlyBrokenBoards(
  sources: ScheduledSource[],
  results: SourceRefreshResult[]
): RefreshAlarm[] {
  const before = new Map(sources.map((source) => [source.id, source.consecutiveFailures || 0]));
  // HTTP 429 means the host throttled us, not that the board is broken;
  // throttling is paced and backed off instead (see host-pacer.ts).
  return results
    .filter((result) => result.status === "failed" &&
      !/\b429\b/.test(result.error || "") &&
      (before.get(result.sourceId) || 0) + 1 === BROKEN_BOARD_FAILURES)
    .map((result) => ({
      code: "board_broken" as const,
      detail: `${result.sourceId} failed ${BROKEN_BOARD_FAILURES} runs in a row: ${
        (result.error || "unknown error").slice(0, 160)
      }`,
    }));
}

/**
 * A run that checks zero boards is healthy only when boards exist and one was
 * checked recently. No enabled boards, or none attempted within
 * STALL_WINDOW_HOURS, means the pipeline is silently doing nothing.
 */
export async function idleRunAlarms(database: D1Database, now: string): Promise<RefreshAlarm[]> {
  const row = await database.prepare(`SELECT COUNT(*) AS enabled,
    MAX(last_attempted_at) AS lastAttempt
    FROM company_sources WHERE enabled=1 AND provider IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(SCHEDULED_PROVIDERS))
    .first<{ enabled: number; lastAttempt: string | null }>();
  return idleAlarmsFrom(Number(row?.enabled || 0), row?.lastAttempt ?? null, now);
}

/** Pure rule behind idleRunAlarms, also used by the public self-test. */
export function idleAlarmsFrom(enabled: number, lastAttempt: string | null, now: string): RefreshAlarm[] {
  if (!enabled) {
    return [{ code: "no_boards_configured", detail: "no enabled boards to check" }];
  }
  const cutoff = Date.parse(now) - STALL_WINDOW_HOURS * 3_600_000;
  if (!lastAttempt || Date.parse(lastAttempt) < cutoff) {
    return [{
      code: "scheduler_stalled",
      detail: `no board checked since ${lastAttempt || "never"} (${enabled} enabled boards)`,
    }];
  }
  return [];
}

/** A run is red when any alarm fired; same rule as refreshCanonicalBoards. */
export function runStatusFor(alarms: RefreshAlarm[], fallback: string) {
  return alarms.length ? "failed" : fallback;
}
