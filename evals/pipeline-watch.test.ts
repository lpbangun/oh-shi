import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
  assert.equal(lateHours("2026-12-26T04:00:00Z", undefined, Date.parse("2026-12-28T04:00:00Z"), [0]), 24);
  assert.equal(lateHours("2026-12-25T04:00:00Z", undefined, Date.parse("2026-12-27T12:00:00Z"), [0]), 44, "a missed Friday scan stays red on Sunday");
  // The post scan rests on Sunday and Monday (UTC).
  assert.equal(lateHours("2026-12-26T04:00:00Z", undefined, Date.parse("2026-12-29T04:00:00Z"), [0, 1]), 24);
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
  assert.deepEqual(moneyProblems({ llm: 7.9, treg: 1.2 }, {}), []);
  assert.match(moneyProblems({ llm: 8.01, treg: 1.2 }, {})[0], /\$8 for AI.*LinkedIn post scans/);
  assert.match(moneyProblems({ llm: 1, treg: 2 }, {})[0], /\$2 for paid data/);
  assert.match(moneyProblems({ llm: 8.1, treg: 2 }, {})[0], /\$10 for all/);
  assert.deepEqual(moneyProblems({ llm: 8.01, treg: 0 }, {}), moneyProblems({ llm: 8.2, treg: 0 }, {}));
});

test("a money limit is a known pause in the last 4 days of a month, and an alarm before that", async () => {
  const { isKnownPause } = await import("../scripts/health/pipeline-watch.mjs");
  assert.equal(isKnownPause(Date.parse("2026-12-29T01:20:00Z")), true);
  assert.equal(isKnownPause(Date.parse("2027-01-01T00:00:00Z")), false);
  assert.equal(isKnownPause(Date.parse("2027-01-20T12:00:00Z")), false);
});

test("the AI money of a job is used up at its own limit or at the limit for all paid calls", async () => {
  const { aiMoneyUsed } = await import("../lib/radar/llm");
  const { memorySpendLedger } = await import("../lib/radar/spend");
  assert.equal(await aiMoneyUsed({ monthlyBudgetUsd: 3 }, memorySpendLedger({ llm: 2.99, treg: 0 }, 5)), false);
  assert.equal(await aiMoneyUsed({ monthlyBudgetUsd: 3 }, memorySpendLedger({ llm: 3, treg: 0 }, 5)), true);
  assert.equal(await aiMoneyUsed({ monthlyBudgetUsd: 3 }, memorySpendLedger({ llm: 1, treg: 4 }, 5)), true);
});

test("other AI jobs leave money for the post scans, for each day left in the month", async () => {
  const { llmConfigFromEnv } = await import("../lib/radar/llm");
  const budget = (reserve: string, day: string) => llmConfigFromEnv({ LLM_API_KEY: "k", LLM_RESERVE_USD_PER_DAY: reserve }, new Date(`${day}T12:00:00Z`))!.monthlyBudgetUsd;
  assert.equal(budget("", "2027-01-01"), 8, "the scans keep the full limit");
  assert.ok(Math.abs(budget("0.15", "2027-01-01") - 3.35) < 1e-9);
  assert.ok(Math.abs(budget("0.15", "2027-01-31") - 7.85) < 1e-9);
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

test("a run that skipped its work is not a success, for the watch and for the clock", async () => {
  const { lastRealSuccess } = await import("../scripts/health/pipeline-watch.mjs");
  const { didNothing, isMissed, markEmptyRuns, DAILY_JOBS, WORK_STEPS } = await import("../scripts/health/start-missed-jobs.mjs");
  const run = (id: number, event: string, conclusion: string, hour: string) => ({
    id, event, conclusion, status: "completed", display_title: "Radar 15 12 * * *", created_at: `2026-12-28T${hour}:00Z`, updated_at: `2026-12-28T${hour}:30Z`,
  });
  const steps = (conclusion: string) => ({ jobs: [{ steps: [{ name: "Pick job", conclusion: "success" }, { name: WORK_STEPS["radar.yml"], conclusion }] }] });
  const get = async (path: string) => steps(path.includes("/101/") ? "skipped" : "success");
  const empty = run(101, "schedule", "success", "15:00"), real = run(102, "schedule", "success", "13:00"), failed = run(103, "workflow_dispatch", "failure", "12:30");
  assert.equal(await didNothing("radar.yml", empty, get), true);
  assert.equal(await didNothing("radar.yml", real, get), false);
  assert.equal(await didNothing("radar.yml", run(104, "workflow_dispatch", "success", "13:00"), async () => { throw new Error("not needed"); }), false);
  assert.equal(await lastRealSuccess("radar.yml", [empty, failed, real], (file: string, item: object) => didNothing(file, item, get)), real);
  // The first run fails after the second one skipped: the clock must start the job again.
  const job = DAILY_JOBS.find((item: { inputs: { job?: string } }) => item.inputs.job === "all-free");
  const now = Date.parse("2026-12-28T17:00:00Z");
  assert.equal(isMissed(job, [empty, failed], now).missed, false, "without the steps it looks done");
  assert.equal(isMissed(job, await markEmptyRuns(job, [empty, failed], now, get), now).missed, true);
});

test("each workflow that can skip its slot names the step that does the work", async () => {
  const { WORK_STEPS } = await import("../scripts/health/start-missed-jobs.mjs");
  const files = readdirSync(".github/workflows").filter((file) => readFileSync(`.github/workflows/${file}`, "utf8").includes("start-missed-jobs.mjs --guard"));
  assert.deepEqual(files.sort(), Object.keys(WORK_STEPS).sort());
  for (const file of files) {
    const after = readFileSync(`.github/workflows/${file}`, "utf8").split(`- name: ${WORK_STEPS[file as keyof typeof WORK_STEPS]}\n`)[1];
    assert.match(after?.split("\n")[0] ?? "", /outputs\.skip != 'true'/, file);
  }
});

test("the alarm sees a dead provider, an old board, a full site and a stopped timer", async () => {
  const { boardProblems, roomProblems, timerProblems } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2026-12-28T12:00:00Z");
  const board = (provider: string, id: number, good: string | null, failures = 0) => ({ sourceId: `${provider}:${id}`, provider, enabled: true, scheduled: true, lastSuccessfulAt: good, consecutiveFailures: failures });
  const five = (provider: string, good: string | null) => [1, 2, 3, 4, 5].map((id) => board(provider, id, good, 5));
  const today = "2026-12-28T08:00:00Z", old = "2026-12-20T08:00:00Z";
  assert.match(boardProblems(five("gem", null), now)[0], /No gem board/);
  assert.deepEqual(boardProblems([...five("gem", null), board("gem", 6, today)], now), [], "the provider answers again");
  assert.deepEqual(boardProblems(five("gem", null).slice(1), now), [], "too few boards to tell");
  assert.match(boardProblems([board("ashby", 1, old, 6), board("ashby", 2, today)], now)[0], /7 days.*ashby:1\.$/);
  assert.deepEqual(boardProblems([board("ashby", 1, "2026-12-24T08:00:00Z", 6)], now), []);
  assert.deepEqual(roomProblems(23_432, 25_000), []);
  assert.match(roomProblems(24_990, 25_000)[0], /25000 open jobs/);
  assert.deepEqual(timerProblems({ boards: "2026-12-28T11:50:00Z", discovery: "2026-12-28T11:45:00Z" }, now), []);
  assert.equal(timerProblems({ boards: null, discovery: "2026-12-28T09:45:00Z" }, now).length, 2);
});

const DAY_ROWS = (at: string) => [
  { kind: "llm", provider: "maker/fast", at, usd: 0.02, units: 40 }, { kind: "llm", provider: "maker/fast (failed)", at, usd: 0, units: 30 },
  { kind: "llm", provider: "maker/backup", at, usd: 0.05, units: 30 }, { kind: "llm", provider: "maker/backup (failed)", at, usd: 0, units: 2 },
];

test("the alarm names an AI model that fails, although its backup does the work", async () => {
  const { modelProblems } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2027-01-12T12:00:00Z");
  const problems = modelProblems(DAY_ROWS("2027-01-12T01:00:00Z"), now);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /maker\/fast gives errors/);
  assert.deepEqual(modelProblems(DAY_ROWS("2027-01-10T01:00:00Z"), now), [], "only the last day counts");
  assert.deepEqual(modelProblems(undefined, now), [], "a Worker from before this change sends no rows");
});

test("the weekly check says when the money will not last", async () => {
  const { isDue, moneyForecast, weeklyReport } = await import("../scripts/health/weekly-check.mjs");
  const now = Date.parse("2027-01-11T00:00:00Z"), limits = { all: 10, llm: 8, treg: 2 };
  const spend = { totals: { llm: 3, treg: 0 }, recent: [{ kind: "llm", provider: "maker/fast", at: "2027-01-08T00:00:00Z", usd: 1.4, units: 10 }] };
  assert.ok(Math.abs(moneyForecast(spend, now).month.llm - 7.2) < 1e-9, "$3 and 21 days of $0.20");
  const signals = { all: 20, week: 9, people: 750 };
  assert.match(weeklyReport({ spend, signals }, limits, now), /The AI models work/);
  const dear = weeklyReport({ spend: { ...spend, totals: { llm: 4, treg: 0 } }, signals }, limits, now);
  assert.match(dear, /AI will cost about \$8\.20 this month/);
  assert.equal(isDue(Date.parse("2027-01-11T13:00:00Z"), undefined, []), true, "Monday");
  assert.equal(isDue(Date.parse("2027-01-11T18:40:00Z"), { created_at: "2027-01-04T13:00:00Z" }, [{}]), false, "one report a week");
  assert.equal(isDue(Date.parse("2027-01-12T13:00:00Z"), undefined, []), false);
});

test("three failed post scans in a row are an alarm at once, two are not", async () => {
  const { failedInRowProblems, WATCHED_WORKFLOWS } = await import("../scripts/health/pipeline-watch.mjs");
  const scan = WATCHED_WORKFLOWS.find((job) => job.file === "people-hiring.yml")!;
  const runs = (...results: string[]) => results.map((conclusion) => ({ conclusion }));
  assert.equal(failedInRowProblems(scan, runs("failure", "failure", "failure", "success")).length, 1);
  assert.deepEqual(failedInRowProblems(scan, runs("failure", "failure", "success")), []);
  assert.deepEqual(failedInRowProblems(scan, runs("success", "failure", "failure", "failure")), []);
  assert.deepEqual(failedInRowProblems({ name: "Board list" }, runs("failure", "failure", "failure")), []);
});
