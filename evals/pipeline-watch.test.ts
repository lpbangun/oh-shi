import assert from "node:assert/strict";
import test from "node:test";

test("pipeline watch reports a stale refresh, no new jobs and a stuck queue", async () => {
  const { coverageProblems } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2026-12-24T12:00:00Z");
  assert.deepEqual(coverageProblems({ lastCanonicalRefresh: "2026-12-24T08:00:00Z", lastDiscoveryRun: "2026-12-24T08:00:00Z", jobsAddedLast24Hours: 50, consecutiveDaysWithoutCompanyGrowth: 0, discoveryFunnel: { queue: { readyToProcess: 100 } } }, now), []);
  const problems = coverageProblems({ lastCanonicalRefresh: "2026-12-23T20:00:00Z", lastDiscoveryRun: null, jobsAddedLast24Hours: 0, consecutiveDaysWithoutCompanyGrowth: 3, discoveryFunnel: { queue: { readyToProcess: 4000 } } }, now);
  assert.equal(problems.length, 5);
});

test("a scheduled job that never ran turns red after its limit", async () => {
  const { lateHours } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2026-12-25T13:00:00Z");
  assert.equal(lateHours(undefined, "2026-12-24T00:31:09Z", now) > 30, true);
  assert.equal(lateHours(undefined, "2026-12-24T12:00:00Z", now) > 30, false);
  assert.equal(lateHours("2026-12-25T12:30:00Z", "2026-12-24T00:31:09Z", now), 0.5);
  assert.equal(lateHours(undefined, undefined, now), Infinity);
});

test("the deploy job runs each new SQL file once: schema first, then data fixes", async () => {
  const { pendingFiles } = await import("../scripts/deploy/apply-sql.mjs");
  const available = ["scripts/sql/once/2026-12-26-bevado.sql", "drizzle/0034_new.sql", "drizzle/0001_a.sql"];
  assert.deepEqual(pendingFiles(available, ["drizzle/0001_a.sql"]), ["drizzle/0034_new.sql", "scripts/sql/once/2026-12-26-bevado.sql"]);
  assert.deepEqual(pendingFiles(available, available), []);
  const { notAdditive } = await import("../scripts/deploy/apply-sql.mjs");
  assert.equal(notAdditive("CREATE TABLE a (id TEXT);\nALTER TABLE jobs ADD COLUMN b TEXT;"), false);
  assert.equal(notAdditive("ALTER TABLE jobs DROP COLUMN b;"), true);
  assert.equal(notAdditive("-- DROP TABLE x is not done here\nCREATE INDEX i ON jobs(id);"), false);
});
