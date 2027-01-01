import assert from "node:assert/strict";
import test from "node:test";

test("pipeline watch reports a stale refresh, no new jobs and a stuck queue", async () => {
  const { coverageProblems, growthProblems } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2026-12-24T12:00:00Z");
  assert.deepEqual(coverageProblems({ lastCanonicalRefresh: "2026-12-24T08:00:00Z", lastDiscoveryRun: "2026-12-24T08:00:00Z", jobsAddedLast24Hours: 50, consecutiveDaysWithoutCompanyGrowth: 0, discoveryFunnel: { queue: { readyToProcess: 100 } } }, now), []);
  const bad = { lastCanonicalRefresh: "2026-12-23T20:00:00Z", lastDiscoveryRun: null, jobsAddedLast24Hours: 0, consecutiveDaysWithoutCompanyGrowth: 3, discoveryFunnel: { queue: { readyToProcess: 4000 } } };
  assert.equal(coverageProblems(bad, now).length, 3, "data stops: an alarm");
  assert.equal(growthProblems(bad).length, 2, "small faults");
});

test("a scheduled job that never ran turns red after its limit", async () => {
  const { lateHours } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2026-12-25T13:00:00Z");
  assert.equal(lateHours(undefined, "2026-12-24T00:31:09Z", now) > 30, true);
  assert.equal(lateHours(undefined, "2026-12-24T12:00:00Z", now) > 30, false);
  assert.equal(lateHours("2026-12-25T12:30:00Z", "2026-12-24T00:31:09Z", now), 0.5);
  assert.equal(lateHours(undefined, undefined, now), Infinity);
  const sunday = (at: Date) => at.getUTCDay() === 0;
  // A job that rests on Sunday (UTC): Saturday 04:00 to Monday 04:00 is 24 hours, not 48.
  assert.equal(lateHours("2026-12-26T04:00:00Z", undefined, Date.parse("2026-12-28T04:00:00Z"), sunday), 24);
  assert.equal(lateHours("2026-12-25T04:00:00Z", undefined, Date.parse("2026-12-27T12:00:00Z"), sunday), 44, "a missed Friday scan stays red on Sunday");
  // The post scan rests on Sunday and Monday (UTC).
  const { scanRests } = await import("../lib/people/season");
  assert.equal(lateHours("2027-01-09T04:00:00Z", undefined, Date.parse("2027-01-12T04:00:00Z"), scanRests), 24);
  // Friday 1 January is a holiday: the scan of Thursday evening is followed by that of Monday evening.
  assert.equal(lateHours("2027-01-01T04:00:00Z", undefined, Date.parse("2027-01-05T00:10:00Z"), scanRests) < 30, true, "no alarm for a holiday next to a weekend");
  assert.equal(lateHours("2027-01-01T04:00:00Z", undefined, Date.parse("2027-01-05T12:00:00Z"), scanRests) > 30, true, "a missed Monday scan is late");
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
  assert.equal(issueAction(["Refresh late", "Raises late"], issue, "Refresh late"), "comment");
  assert.equal(issueAction([], issue, "Refresh late"), "close");
});

test("radar jobs are watched one by one, not by any radar run", async () => {
  const { WATCHED_WORKFLOWS, runsOfJob } = await import("../scripts/health/pipeline-watch.mjs");
  const linkedin = WATCHED_WORKFLOWS.find((workflow: { name: string }) => workflow.name === "LinkedIn dates (weekly)");
  const runs = [
    { display_title: "Radar news-search", conclusion: "success" },
    { display_title: "Radar 30 13 * * 1", conclusion: "failure" },
    { display_title: "Radar linkedin", conclusion: "failure" },
  ];
  // 25 Dec 2026: the news search was green, so a dead job in the same workflow looked fine.
  assert.deepEqual(runsOfJob(linkedin, runs).map((run: { conclusion: string }) => run.conclusion), ["failure", "failure"]);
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

test("a gone board with no open jobs leaves the alarm; one with open jobs stays", async () => {
  const { boardProblems } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2027-01-01T08:00:00Z");
  const gone = {
    sourceId: "bamboohr:fablewick", provider: "bamboohr", enabled: true, scheduled: true,
    lastSuccessfulAt: "2026-12-20T08:00:00Z", consecutiveFailures: 6,
    lastError: "bamboohr board fablewick account expired", openJobCount: 0,
  };
  assert.deepEqual(boardProblems([gone], now), [], "closed jobs leave nothing to report");
  assert.match(boardProblems([{ ...gone, openJobCount: 2 }], now)[0], /bamboohr:fablewick\.$/, "jobs still open keep the alarm");
  assert.match(boardProblems([{ ...gone, openJobCount: undefined }], now)[0], /bamboohr:fablewick\.$/, "a boards answer without the count keeps the alarm");
  assert.match(boardProblems([{ ...gone, lastError: "bamboohr board fablewick returned 401" }], now)[0], /bamboohr:fablewick\.$/, "a plain 401 is not a gone board");
});

test("the alarm sees a dead provider, an old board, a full site and a stopped timer", async () => {
  const { boardProblems, providerProblems, roomProblems, timerProblems } = await import("../scripts/health/pipeline-watch.mjs");
  const now = Date.parse("2026-12-28T12:00:00Z");
  const board = (provider: string, id: number, good: string | null, failures = 0) => ({ sourceId: `${provider}:${id}`, provider, enabled: true, scheduled: true, lastSuccessfulAt: good, consecutiveFailures: failures });
  const five = (provider: string, good: string | null) => [1, 2, 3, 4, 5].map((id) => board(provider, id, good, 5));
  const today = "2026-12-28T08:00:00Z", old = "2026-12-20T08:00:00Z";
  assert.match(providerProblems(five("gem", null), now)[0], /No gem board/);
  assert.deepEqual(boardProblems(five("gem", old), now), [], "the alarm names the provider, not each board");
  assert.deepEqual(providerProblems([...five("gem", null), board("gem", 6, today)], now), [], "the provider answers again");
  assert.deepEqual(providerProblems(five("gem", null).slice(1), now), [], "too few boards to tell");
  assert.match(boardProblems([board("ashby", 1, old, 6), board("ashby", 2, today)], now)[0], /7 days.*ashby:1\.$/);
  assert.deepEqual(boardProblems([board("ashby", 1, "2026-12-24T08:00:00Z", 6)], now), []);
  const waits = { ...board("ashby", 1, old, 6), lastCheckedAt: "2026-12-26T08:00:00Z" };
  assert.deepEqual(boardProblems([waits, board("ashby", 2, today)], now), [], "its next check closes the jobs");
  assert.match(boardProblems([{ ...waits, lastCheckedAt: "2026-12-27T09:00:00Z" }, board("ashby", 2, today)], now)[0], /ashby:1/, "a check after the week did not close them");
  assert.match(boardProblems([waits, board("ashby", 2, "2026-12-31T08:00:00Z")], Date.parse("2026-12-31T12:00:00Z"))[0], /ashby:1/, "the check never came");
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

test("the refresh alarm judges the refresh job, not the four-hour chain around it", async () => {
  const watch = await import("../scripts/health/pipeline-watch.mjs");
  const refresh = watch.WATCHED_WORKFLOWS.find((workflow: { file: string }) => workflow.file === "daily-refresh.yml");
  assert.equal(refresh?.job, "refresh", "daily-refresh.yml watches its refresh job");
  const now = Date.parse("2026-12-31T07:18:03Z");
  type Run = { id: number; status: string; conclusion: string | null; run_started_at: string; created_at: string; display_title: string };
  type Job = { name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null };
  const run = (id: number, status: string, conclusion: string | null, started: string): Run => ({
    id, status, conclusion, run_started_at: started, created_at: started, display_title: "Scheduled discovery and canonical refresh",
  });
  const job = (name: string, status: string, conclusion: string | null, started: string | null, done: string | null): Job =>
    ({ name, status, conclusion, started_at: started, completed_at: done });
  const jobsOf = (runs: Run[], byId: Record<number, Job[]>) => (item: Run) => byId[item.id] ?? [];
  const results = async (runs: Run[], byId: Record<number, Job[]>) =>
    await watch.jobRuns(refresh, runs, jobsOf(runs, byId));

  // 31 Dec 2026 07:18: the 04:37 run is still open (its chain keeps it for 4 h), but its refresh job succeeded at 04:38:50.
  const inProgress = await results(
    [run(1, "in_progress", null, "2026-12-31T04:37:45Z")],
    { 1: [
      job("refresh", "completed", "success", "2026-12-31T04:37:55Z", "2026-12-31T04:38:50Z"),
      job("chain", "in_progress", null, "2026-12-31T04:37:54Z", null),
    ] },
  );
  const healthy = watch.workflowProblems(refresh, inProgress, { now });
  assert.equal(healthy.success?.run_started_at, "2026-12-31T04:38:50Z");
  assert.ok(healthy.gap < 9, `${healthy.gap} h`);
  assert.deepEqual(healthy.problems, []);

  // 30 Dec: the run started at 22:18 but waited in the queue; its refresh job ran 00:37:41 to 00:39:21.
  const queued = await results(
    [run(2, "completed", "success", "2026-12-30T22:18:02Z")],
    { 2: [
      job("refresh", "completed", "success", "2026-12-31T00:37:41Z", "2026-12-31T00:39:21Z"),
      job("chain", "completed", "success", "2026-12-31T00:37:42Z", "2026-12-31T04:37:47Z"),
    ] },
  );
  const queuedHealth = watch.workflowProblems(refresh, queued, { now });
  assert.equal(queuedHealth.success?.run_started_at, "2026-12-31T00:39:21Z");
  assert.ok(queuedHealth.gap < 9, `${queuedHealth.gap} h`);
  assert.deepEqual(queuedHealth.problems, []);

  // A failed refresh job is no good run, even while the chain is in progress or after the run says success.
  for (const status of ["in_progress", "completed"]) {
    const failed = await results(
      [run(3, status, status === "completed" ? "success" : null, "2026-12-31T04:37:45Z")],
      { 3: [
        job("refresh", "completed", "failure", "2026-12-31T04:37:55Z", "2026-12-31T04:38:20Z"),
        job("chain", status === "completed" ? "completed" : "in_progress", "success", "2026-12-31T04:37:54Z", status === "completed" ? "2026-12-31T08:37:47Z" : null),
      ] },
    );
    assert.equal(failed[0].conclusion, "failure");
    const ill = watch.workflowProblems(refresh, failed, { now, onMainAt: "2026-12-24T00:00:00Z" });
    assert.equal(ill.success, undefined);
    assert.equal(ill.problems.length, 1);
    assert.match(ill.problems[0], /no successful run for more than 9 h|never succeeded/);
  }

  // More than 9 h after the last good refresh still alarms when the newest refresh failed.
  const stale = await results(
    [run(4, "completed", "failure", "2026-12-31T04:37:45Z"), run(5, "completed", "success", "2026-12-30T19:58:00Z")],
    {
      4: [job("refresh", "completed", "failure", "2026-12-31T04:37:55Z", "2026-12-31T04:38:20Z")],
      5: [job("refresh", "completed", "success", "2026-12-30T19:58:00Z", "2026-12-30T20:00:00Z")],
    },
  );
  const alarm = watch.workflowProblems(refresh, stale, { now });
  assert.match(alarm.problems[0], /Job refresh and discovery: no successful run for more than 9 h/);
});

test("small faults come once a day, not at all when there are none, and the same list only once a week", async () => {
  const { sendSummary, summaryDue } = await import("../scripts/health/daily-summary.mjs");
  const morning = Date.parse("2027-01-02T13:00:00Z"), day = 86_400_000;
  const post = (list: string[], at: number) => ({ created_at: new Date(at).toISOString(), body: `Text\n<!-- small\n${list.join("\n")}\n-->` });
  assert.equal(summaryDue([], [], morning), false, "no fault, no email");
  assert.equal(summaryDue(["A"], [], Date.parse("2027-01-02T07:00:00Z")), false, "not at night");
  assert.equal(summaryDue(["A"], [], morning), true);
  assert.equal(summaryDue(["A", "B"], [post(["A"], morning)], morning + 6 * 3_600_000), false, "one a day");
  assert.equal(summaryDue(["A"], [post(["A"], morning - day)], morning), false, "the same list");
  assert.equal(summaryDue(["A", "B"], [post(["A"], morning - day)], morning), true);
  assert.equal(summaryDue(["A"], [post(["A"], morning - 7 * day)], morning), true);
  const calls: Array<{ path: string; body?: string }> = [];
  const github = async (path: string, init?: { body?: string }) => { calls.push({ path, body: init?.body }); return []; };
  await sendSummary(github, [], "owner", morning);
  assert.equal(calls.length, 0);
  await sendSummary(github, ["A"], "owner", morning);
  assert.deepEqual(calls.map((call) => call.path), ["/issues?state=open&per_page=100", "/issues"]);
  assert.deepEqual(JSON.parse(calls[1].body!).assignees, ["owner"]);
});

test("one bad answer of the site is no alarm, three are", async () => {
  const { threeTries } = await import("../scripts/health/pipeline-watch.mjs");
  let asked = 0;
  assert.equal(await threeTries(async () => { asked += 1; if (asked < 3) throw new Error("HTTP 503"); return "ok"; }, 0), "ok");
  await assert.rejects(threeTries(async () => { throw new Error("HTTP 503"); }, 0), /503/);
});
