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
  // A job that rests on Sunday (UTC): Saturday 04:00 to Monday 04:00 is 24 hours, not 48.
  assert.equal(lateHours("2026-12-26T04:00:00Z", undefined, Date.parse("2026-12-28T04:00:00Z"), 0), 24);
  assert.equal(lateHours("2026-12-25T04:00:00Z", undefined, Date.parse("2026-12-27T12:00:00Z"), 0), 44, "a missed Friday scan stays red on Sunday");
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

test("the alarm opens one issue, comments only on new problems, and closes when green", async () => {
  const { issueAction } = await import("../scripts/health/pipeline-watch.mjs");
  const issue = { number: 1 };
  assert.equal(issueAction([], undefined, ""), "none");
  assert.equal(issueAction(["Refresh late"], undefined, ""), "open");
  assert.equal(issueAction(["Refresh late"], issue, "Refresh late"), "none");
  assert.equal(issueAction(["Refresh late", "X posts late"], issue, "Refresh late"), "comment");
  assert.equal(issueAction([], issue, "Refresh late"), "close");
});

test("radar jobs are watched one by one, not by any radar run", async () => {
  const { WATCHED_WORKFLOWS, runsOfJob } = await import("../scripts/health/pipeline-watch.mjs");
  const x = WATCHED_WORKFLOWS.find((workflow: { name: string }) => workflow.name === "X posts");
  const runs = [
    { display_title: "Radar 50 */3 * * 1-5", conclusion: "success" },
    { display_title: "Radar 0 13 * * *", conclusion: "failure" },
    { display_title: "Radar x", conclusion: "failure" },
  ];
  // 25 Dec 2026: news search every 3 h was green, so a dead X search looked fine.
  assert.deepEqual(runsOfJob(x, runs).map((run: { conclusion: string }) => run.conclusion), ["failure", "failure"]);
  assert.ok(WATCHED_WORKFLOWS.some((workflow: { file: string }) => workflow.file === "people-hiring.yml"));
});

test("the alarm names a reached money limit, with text that stays the same from run to run", async () => {
  const { moneyProblems } = await import("../scripts/health/pipeline-watch.mjs");
  assert.deepEqual(moneyProblems({ llm: 2.9, treg: 1.2 }, {}), []);
  assert.match(moneyProblems({ llm: 3.01, treg: 1.2 }, {})[0], /\$3 for AI.*LinkedIn post scans/);
  assert.match(moneyProblems({ llm: 1, treg: 2 }, {})[0], /\$2 for paid data/);
  assert.match(moneyProblems({ llm: 3.1, treg: 2 }, {})[0], /\$5 for all/);
  assert.deepEqual(moneyProblems({ llm: 3.01, treg: 0 }, {}), moneyProblems({ llm: 3.2, treg: 0 }, {}));
});

test("other AI jobs leave money for the post scans, for each day left in the month", async () => {
  const { llmConfigFromEnv } = await import("../lib/radar/llm");
  const budget = (reserve: string, day: string) => llmConfigFromEnv({ LLM_API_KEY: "k", LLM_RESERVE_USD_PER_DAY: reserve }, new Date(`${day}T12:00:00Z`))!.monthlyBudgetUsd;
  assert.equal(budget("", "2027-01-01"), 3, "the scans keep the full limit");
  assert.ok(Math.abs(budget("0.07", "2027-01-01") - 0.83) < 1e-9);
  assert.ok(Math.abs(budget("0.07", "2027-01-31") - 2.93) < 1e-9);
});

test("a live check that fails once is tried again; a fault that stays still fails", async () => {
  const { NotNow, runCheck } = await import("../scripts/deploy/check-live.mjs");
  const noWait = async () => {};
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls === 1) throw new Error("D1 DB is overloaded"); return "ok"; };
  assert.deepEqual(await runCheck(flaky, 0, noWait), { line: "ok", retried: true });
  await assert.rejects(runCheck(async () => { throw new Error("HTTP 500"); }, 0, noWait), /HTTP 500/);
  assert.deepEqual(await runCheck(async () => "fine", 0, noWait), { line: "fine", retried: false });
  assert.match((await runCheck(async () => { throw new NotNow("paused"); }, 0, noWait)).line, /not checked: paused/);
});

test("a raises list that stops turns red after 4 normal days, but not over the holidays", async () => {
  const { raiseProblems } = await import("../scripts/health/pipeline-watch.mjs");
  assert.deepEqual(raiseProblems("2026-12-23", Date.parse("2027-01-04T12:00:00Z")), [], "20 December to 3 January does not count");
  assert.deepEqual(raiseProblems("2026-10-02", Date.parse("2026-10-05T12:00:00Z")), []);
  assert.match(raiseProblems("2026-12-23", Date.parse("2027-01-09T12:00:00Z"))[0], /No new raise since 2026-12-23/);
  assert.equal(raiseProblems(undefined).length, 1);
});

test("the alarm sees when the public address stops showing our site", async () => {
  const { addressProblems } = await import("../scripts/health/pipeline-watch.mjs");
  const site = "https://public.example", worker = "https://worker.example";
  const calls: string[] = [];
  const answers = (there: string | null, here: string | null) => (async (url: string, init?: RequestInit) => {
    calls.push(url);
    assert.equal(init?.headers, undefined, "no token goes to the public address");
    const sha = url.startsWith(site) ? there : here;
    return sha ? Response.json({ deployed_sha: sha }) : new Response("error code: 1034", { status: 403 });
  }) as typeof fetch;
  const check = (there: string | null, here: string | null) => addressProblems(site, worker, answers(there, here), 0);
  assert.deepEqual(await check("new", "new"), []);
  assert.equal(calls.length, 2, "one try when all is well");
  assert.match((await check("old", "new"))[0], /another version or another site/);
  assert.match((await check(null, "new"))[0], /an error or no answer/);
  assert.deepEqual(await check("new", null), [], "the other checks report a Worker that does not answer");
});
