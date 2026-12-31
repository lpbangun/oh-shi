import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { BOARD_CRON, DISCOVERY_CRON, runWorkerCron } from "../lib/worker-clock";

type Job = { file: string; slot: string; weekday?: number; rests?: (at: Date) => boolean; inputs: Record<string, string>; switchVar?: string; retry?: boolean };
type Run = { id: number; created_at: string; updated_at?: string; status: string; conclusion: string | null; display_title?: string };
const load = async () => await import("../scripts/health/start-missed-jobs.mjs") as unknown as {
  DAILY_JOBS: Job[]; MAX_ATTEMPTS: number;
  isMissed(job: Job, runs: Run[], now: number, vars?: Record<string, string | undefined>): { missed: boolean; reason: string };
};
const at = (time: string) => Date.parse(`2026-12-${time}:00Z`);
let next = 0;
const run = (time: string, conclusion: string | null = "success", title?: string): Run => ({
  id: ++next, created_at: `2026-12-${time}:00Z`, status: conclusion ? "completed" : "in_progress", conclusion, display_title: title,
});

test("the clock starts a daily job that did not start, and starts a failed one again", async () => {
  const { DAILY_JOBS, isMissed, MAX_ATTEMPTS } = await load();
  const job = (file: string, name?: string) => DAILY_JOBS.find((item) => item.file === file && (!name || item.inputs.job === name))!;
  const list = job("board-list.yml"), imp = job("board-import.yml"), free = job("radar.yml", "all-free");
  const now = at("24T16:30"), on = { BOARD_IMPORT_DAILY: "on" };
  const missed = (item: Job, runs: Run[], time = now) => isMissed(item, runs, time, on).missed;

  assert.ok(missed(list, []) && missed(imp, []));
  assert.equal(isMissed(imp, [], now, {}).missed, false, "the job's own switch is respected");
  assert.equal(missed(imp, [], at("24T09:10")), false, "a job starts 15 minutes after its slot");
  assert.equal(missed(imp, [], at("24T09:20")), true);
  assert.equal(missed(imp, [run("24T16:00", null)]), false, "a queued or running one counts");
  assert.equal(missed(imp, [run("23T12:31")]), true, "yesterday's run does not count");
  assert.equal(missed(list, [run("24T09:20")], at("25T07:50")), false, "a run counts until the next slot, 24 hours later");
  assert.equal(missed(free, [run("24T15:50", "success", "Radar news-search")]), true, "news search is another job");
  assert.equal(missed(free, [run("24T14:00", "success", "Radar all-free")]), false);
  assert.equal(missed(list, [run("24T10:00", "cancelled")]), true, "a run that the queue cancelled did nothing");

  assert.equal(missed(list, [run("24T16:00", "failure")]), false, "a failed job waits one hour");
  assert.equal(missed(list, [run("24T15:00", "failure")]), true, "then it starts again");
  assert.equal(missed(list, [run("24T15:00", "failure"), run("24T10:00")]), false, "one success is enough");
  assert.equal(missed(list, Array.from({ length: MAX_ATTEMPTS }, () => run("24T12:00", "failure"))), false, "it does not try for ever");
  assert.equal(missed(job("pipeline-watch.yml"), [run("24T12:41", "failure")]), false, "a red watch is an answer");

  const weekly = job("radar.yml", "linkedin");
  const monday = run("21T19:00", "success", "Radar linkedin");
  assert.equal(missed(weekly, [monday], at("24T16:30")), false, "a weekly job runs once a week");
  assert.equal(missed(weekly, [monday], at("28T13:20")), false);
  assert.equal(missed(weekly, [monday], at("28T13:50")), true);

  // 26 December 2026 is a Saturday. The Sunday and Monday 00:10 UTC slots are Saturday and Sunday evening in the US.
  const posts = job("people-hiring.yml"), scan = { PEOPLE_SCAN: "on" };
  assert.equal(isMissed(posts, [run("26T00:20")], at("27T12:00"), scan).missed, false, "no post scan on Saturday");
  assert.equal(isMissed(posts, [run("26T00:20")], at("28T12:00"), scan).missed, false, "no post scan on Sunday");
  assert.equal(isMissed(posts, [run("26T00:20")], at("29T00:30"), scan).missed, true, "the Monday scan covers the weekend");
  assert.equal(isMissed(posts, [run("24T00:20")], at("26T12:00"), scan).missed, true, "25 December: the scan of Thursday evening is still made up");
  assert.equal(isMissed(posts, [run("25T00:20")], at("26T12:00"), scan).missed, false, "no post scan on Christmas Day");

  const shots = DAILY_JOBS.filter((item) => item.file === "site-shots.yml");
  assert.deepEqual(shots.map((item) => item.slot), ["05:40", "17:40"]);
  assert.equal(missed(shots[0], [run("24T23:41")], at("25T10:40")), true, "each slot is checked on its own");
  assert.equal(missed(shots[1], [run("24T23:41")], at("25T10:40")), false);
});

test("raise lookup runs twice a day, and its second slot is later than radar all-free", async () => {
  const { DAILY_JOBS } = await load();
  const slots = DAILY_JOBS.filter((item) => item.file === "raise-lookup.yml").map((item) => item.slot);
  const free = DAILY_JOBS.find((item) => item.file === "radar.yml" && item.inputs.job === "all-free")!.slot;
  assert.deepEqual(slots, ["10:20", "15:30"]);
  assert.ok(slots[1] > free);
});

test("one clock: GitHub's own cron stays on three workflows, and the clock's inputs exist and make a real run", async () => {
  const { DAILY_JOBS } = await load();
  const cron: string[] = [];
  for (const file of await readdir(".github/workflows")) {
    if (/^ {2}schedule:/m.test(await readFile(`.github/workflows/${file}`, "utf8"))) cron.push(file);
  }
  // The refresh starts the chain again, the watch must not need the chain, and sources.yml is a weekly test.
  assert.deepEqual(cron.sort(), ["daily-refresh.yml", "pipeline-watch.yml", "sources.yml"]);
  for (const job of DAILY_JOBS) {
    const text = await readFile(`.github/workflows/${job.file}`, "utf8");
    assert.match(text, /^ {2}workflow_dispatch:/m, job.file);
    for (const input of Object.keys(job.inputs)) assert.match(text, new RegExp(`^ {6}${input}:`, "m"), `${job.file} has no input ${input}`);
    if (/^ {6}(?:write|mode|dry_run):/m.test(text)) assert.ok(Object.keys(job.inputs).length, `${job.file} makes a dry run by default`);
  }
});

test("the Worker's timer checks boards and reads new companies through its own refresh route", async () => {
  const seen: Request[] = [];
  const send = (status: number, body: unknown) => async (request: Request) => { seen.push(request); return Response.json(body, { status }); };
  assert.match(await runWorkerCron({ cron: BOARD_CRON, scheduledTime: 600_000 }, "tok", send(200, { canonical: { boards: 40, opened: 3, closed: 1 } })), /boards 40, opened 3/);
  assert.match(await runWorkerCron({ cron: DISCOVERY_CRON, scheduledTime: 900_000 }, "tok", send(200, { discovery: { candidates_processed: 10 } })), /read 10/);
  assert.match(await runWorkerCron({ cron: BOARD_CRON, scheduledTime: 1 }, "tok", send(502, { canonical: { boards: 40 } })), /boards 40/, "an alarm is not a failed tick");
  assert.deepEqual(seen.map((request) => new URL(request.url).search.slice(0, 16)), ["?phase=canonical", "?phase=discovery", "?phase=canonical"]);
  assert.ok(seen.every((request) => new URL(request.url).searchParams.get("coverage") === "skip"), "a tick does not count the whole site");
  assert.deepEqual([seen[0].method, seen[0].headers.get("authorization"), seen[0].headers.get("idempotency-key")], ["POST", "Bearer tok", "cron-boards-600000"]);
  await assert.rejects(runWorkerCron({ cron: BOARD_CRON, scheduledTime: 1 }, "tok", send(500, { error: "D1 down" })), /D1 down/);
  await assert.rejects(runWorkerCron({ cron: BOARD_CRON, scheduledTime: 1 }, undefined, send(200, {})), /INGEST_TOKEN/);
});

test("the Worker's timer opens the home page twice an hour, and a broken home page never stops it", async () => {
  const seen: string[] = [];
  const send = async (request: Request) => {
    const path = new URL(request.url).pathname;
    seen.push(path);
    if (path === "/") throw new Error("home is down");
    return Response.json({ discovery: { candidates_processed: 1 } });
  };
  for (const minute of [5, 15, 25, 35, 45, 55]) await runWorkerCron({ cron: DISCOVERY_CRON, scheduledTime: Date.UTC(2026, 11, 28, 6, minute) }, "tok", send);
  assert.equal(seen.filter((path) => path === "/").length, 2);
  assert.equal(seen.filter((path) => path === "/api/internal/refresh").length, 6, "each tick still does its own work");
});
