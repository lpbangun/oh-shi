import assert from "node:assert/strict";
import test from "node:test";

test("the refresh chain starts a daily job only when GitHub missed it", async () => {
  const { DAILY_JOBS, isMissed, dailyRuns } = await import("../scripts/health/start-missed-jobs.mjs");
  const list = DAILY_JOBS.find((job: { file: string }) => job.file === "board-list.yml");
  const imp = DAILY_JOBS.find((job: { file: string }) => job.file === "board-import.yml");
  const free = DAILY_JOBS.find((job: { inputs: { job?: string } }) => job.inputs.job === "all-free");
  const now = Date.parse("2026-12-24T16:30:00Z");
  const on = { BOARD_IMPORT_DAILY: "on" };

  // 24 Dec: no run at all, slot long past.
  assert.equal(isMissed(list, [], now, on).missed, true);
  assert.equal(isMissed(imp, [], now, on).missed, true);
  // The switch is respected.
  assert.equal(isMissed(imp, [], now, {}).missed, false);
  // Slot only just passed: wait for GitHub.
  assert.equal(isMissed(imp, [], Date.parse("2026-12-24T13:00:00Z"), on).missed, false);
  // A late scheduled run, or one still queued, counts: no second start.
  const late = [{ id: 1, created_at: "2026-12-24T16:26:54Z", status: "completed", conclusion: "failure" }];
  assert.equal(isMissed(list, late, now, on).missed, false);
  const queued = [{ id: 2, created_at: "2026-12-24T16:00:00Z", status: "queued", conclusion: null }];
  assert.equal(isMissed(imp, queued, now, on).missed, false);
  // Yesterday's run does not count for today.
  const yesterday = [{ id: 3, created_at: "2026-12-23T12:31:00Z", status: "completed", conclusion: "success" }];
  assert.equal(isMissed(imp, yesterday, now, on).missed, true);
  // Radar: only the all-free run counts, not the news search every 3 h.
  const news = [{ id: 4, created_at: "2026-12-24T15:50:00Z", status: "completed", conclusion: "success", display_title: "Radar 50 */3 * * 1-5" }];
  assert.equal(isMissed(free, news, now, on).missed, true);
  const daily = [{ id: 5, created_at: "2026-12-24T14:00:00Z", status: "completed", conclusion: "success", display_title: "Radar all-free" }];
  assert.equal(isMissed(free, daily, now, on).missed, false);
  // The import's own guard ignores its own run.
  assert.equal(dailyRuns(imp, [{ id: 9, created_at: "2026-12-24T16:29:00Z", status: "in_progress", conclusion: null }], now, 9).length, 0);
});
