import { env } from "cloudflare:workers";
import { apiEnvelope, ensureDatabase } from "@/lib/data";
import { BROKEN_BOARD_FAILURES, CANARY_BOARDS, STALL_WINDOW_HOURS } from "@/lib/refresh-alarms";
import { TEST_CANARY, getLastRefreshRun, getTestCanary } from "@/lib/pipeline-status";
import { CHECK_TIERS } from "@/lib/refresh-schedule";
import { MISS_CONFIRM_GAP_MS, STRUCTURED_MISS_CONFIRM_GAP_MS } from "@/lib/canonical-refresh-store";

export const dynamic = "force-dynamic";

// Pipeline health: the last refresh run (status and alarms), the canary
// boards, the test canary switch, and the rules that drive checks/closures.
export async function GET() {
  await ensureDatabase();
  const now = new Date().toISOString();
  const [lastRun, testCanary] = await Promise.all([
    getLastRefreshRun(env.DB),
    getTestCanary(env.DB, now),
  ]);
  return Response.json(apiEnvelope({
    lastRun,
    canaries: CANARY_BOARDS,
    testCanary: { ...TEST_CANARY, ...testCanary },
    rules: {
      checkTierHours: CHECK_TIERS,
      closeAfterCleanMisses: 2,
      missConfirmGapHours: MISS_CONFIRM_GAP_MS / 3_600_000,
      careerPageMissConfirmGapHours: STRUCTURED_MISS_CONFIRM_GAP_MS / 3_600_000,
      brokenBoardAfterFailures: BROKEN_BOARD_FAILURES,
      stalledAfterHoursWithoutCheck: STALL_WINDOW_HOURS,
    },
  }), { headers: { "Cache-Control": "no-store" } });
}
