import {
  BROKEN_BOARD_FAILURES,
  checkCanaries,
  idleAlarmsFrom,
  newlyBrokenBoards,
  runStatusFor,
} from "@/lib/refresh-alarms";
import { TEST_CANARY } from "@/lib/pipeline-status";
import type { ScheduledSource } from "@/lib/refresh-schedule-store";

export const dynamic = "force-dynamic";

// Public alarm self-test. Runs the same alarm code the refresh uses against
// deliberately bad inputs, touching no real board or job:
// 1. fetches the test canary (a board that does not exist),
// 2. a synthetic board reaching the broken threshold,
// 3. a run that checks 0 boards with none configured,
// 4. a run that checks 0 boards while nothing was checked for days.
// Every case must report "failed"; the response says which alarm fired.
export async function GET() {
  const now = new Date().toISOString();
  const canary = await checkCanaries([TEST_CANARY]);
  const synthetic = {
    id: "selftest:broken-board", companyId: "selftest", provider: "greenhouse",
    boardId: "broken-board", contentHash: null, lastChangedAt: null,
    firstDiscoveredAt: null, consecutiveFailures: BROKEN_BOARD_FAILURES - 1,
    latestFundingDate: null,
  } as ScheduledSource;
  const broken = newlyBrokenBoards([synthetic], [{
    sourceId: synthetic.id, companyId: "selftest", provider: "greenhouse",
    status: "failed", observed: 0, verified: 0, opened: 0, closed: 0,
    error: "selftest: HTTP 500",
  }]);
  const zeroBoards = idleAlarmsFrom(0, null, now);
  const stalled = idleAlarmsFrom(50, new Date(Date.parse(now) - 3 * 86_400_000).toISOString(), now);
  const cases = [
    { case: "broken_test_canary", alarms: canary },
    { case: "board_failing_twice", alarms: broken },
    { case: "zero_boards_configured", alarms: zeroBoards },
    { case: "zero_boards_checked_for_days", alarms: stalled },
  ].map((item) => ({ ...item, runStatus: runStatusFor(item.alarms, "success") }));
  return Response.json({
    generated_at: now,
    passed: cases.every((item) => item.runStatus === "failed"),
    cases,
  }, { headers: { "Cache-Control": "public, max-age=300, s-maxage=300" } });
}
