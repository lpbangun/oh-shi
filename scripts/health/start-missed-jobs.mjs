#!/usr/bin/env node
// The clock of the daily jobs. GitHub starts its own schedules 3 to 7 hours
// late or never (24-25 Dec 2026), so the four-hour refresh chain runs this
// script all the time and starts each job soon after its slot. A daily job that
// failed is started again, at most MAX_ATTEMPTS times in one slot. $0: it only
// reads the run lists and starts workflows.
//
//   node scripts/health/start-missed-jobs.mjs            one pass
//   node scripts/health/start-missed-jobs.mjs --until 1798300000
//       a pass every 10 minutes until that time (epoch seconds)
//   node scripts/health/start-missed-jobs.mjs --dry-run  only print
//   node scripts/health/start-missed-jobs.mjs --guard radar.yml [--job x]
//       print "skip=true" when another run already did (or does) this slot.
//       A late GitHub schedule uses it, so one day never gets two runs.
//
// Env: GITHUB_REPOSITORY, GH_TOKEN, and the jobs' own switches BOARD_IMPORT_DAILY, PEOPLE_SCAN.

const HOUR = 3_600_000;

// A job: its slot (UTC), the inputs of a real run (some workflows make a dry
// run by default), and how to tell its run apart (Radar runs many jobs; its
// run name says which). weekday: 1 = only on Mondays. skipWeekdays: no slot on those UTC days.
// The post scans rest on Saturday and Sunday (US Eastern). The Monday scan reads the whole weekend.
export const DAILY_JOBS = [
  { file: "headless-detect.yml", slot: "05:45", inputs: {} },
  { file: "board-list.yml", slot: "08:00", inputs: {} },
  { file: "raise-lookup.yml", slot: "10:20", inputs: {} },
  { file: "daily-funding-discovery.yml", slot: "11:20", inputs: {} },
  { file: "board-import.yml", slot: "09:00", inputs: { write: "on" }, switchVar: "BOARD_IMPORT_DAILY" },
  { file: "radar.yml", slot: "12:15", inputs: { job: "all-free" }, title: /^Radar (all-free|15 12 \* \* \*)$/ },
  { file: "radar.yml", slot: "13:00", skipWeekdays: [6, 0], inputs: { job: "x" }, title: /^Radar (x|0 13 \* \* \*)$/ },
  { file: "radar.yml", slot: "13:30", weekday: 1, inputs: { job: "linkedin" }, title: /^Radar (linkedin|30 13 \* \* 1)$/ },
  { file: "radar.yml", slot: "14:30", inputs: { job: "free-check" }, title: /^Radar (free-check|30 14 \* \* \*)$/ },
  { file: "weekly-check.yml", slot: "14:00", weekday: 1, inputs: {} },
  { file: "repost-check.yml", slot: "14:15", weekday: 1, inputs: {} },
  { file: "funding-stage.yml", slot: "14:40", inputs: { mode: "write" } },
  // 00:10 UTC on Sunday and Monday is Saturday and Sunday evening in the US.
  { file: "people-hiring.yml", slot: "00:10", skipWeekdays: [0, 1], inputs: { dry_run: "false" }, switchVar: "PEOPLE_SCAN" },
  // Site pictures and the watch run four times a day; each slot is checked on its own.
  ...["05:40", "11:40", "17:40", "23:40"].map((slot) => ({ file: "site-shots.yml", slot, inputs: {} })),
  // A red watch is a true answer, so it is never started again.
  ...["00:40", "06:40", "12:40", "18:40"].map((slot) => ({ file: "pipeline-watch.yml", slot, inputs: {}, retry: false })),
];
/**
 * The step that does the work, in each workflow that asks --guard. When the guard says
 * "skip", GitHub still calls the run a success: only this step shows that it did nothing.
 */
export const WORK_STEPS = {
  "board-import.yml": "Check new recent boards and import the startups",
  "funding-stage.yml": "Look up funding stages",
  "people-hiring.yml": "Scan",
  "radar.yml": "Run radar job",
  "raise-lookup.yml": "Look up new raises",
};
const emptyRuns = new Map();

/** True for a green run that skipped its work. Only GitHub's own schedule can skip, so few runs need the extra read. */
export async function didNothing(file, run, get = github) {
  const step = WORK_STEPS[file];
  if (!step || run.event !== "schedule" || run.conclusion !== "success") return false;
  if (!emptyRuns.has(run.id)) {
    const { jobs = [] } = await get(`/actions/runs/${run.id}/jobs`);
    emptyRuns.set(run.id, jobs.some((job) => job.steps?.some((item) => item.name === step && item.conclusion === "skipped")));
  }
  return emptyRuns.get(run.id);
}

/** Marks the runs of this slot that did nothing as "skipped", so that they do not count as done. */
export async function markEmptyRuns(job, runs, now, get = github) {
  for (const run of slotRuns(job, runs, now)) if (await didNothing(job.file, run, get)) run.conclusion = "skipped";
  return runs;
}

/** GitHub gets this long to start its own schedule. */
export const GRACE_HOURS = 0.25;
export const MAX_ATTEMPTS = 3;
export const RETRY_AFTER_HOURS = 1;
const PASS_MINUTES = 10;

// The last slot time at or before now.
/** @param {string} slot @param {number} now @param {number} [weekday] @param {number[]} [skipWeekdays] */
export function lastSlot(slot, now, weekday, skipWeekdays = []) {
  const [hour, minute] = slot.split(":").map(Number);
  const day = new Date(now);
  let time = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute);
  if (time > now) time -= 24 * HOUR;
  while ((weekday !== undefined && new Date(time).getUTCDay() !== weekday) || skipWeekdays.includes(new Date(time).getUTCDay())) time -= 24 * HOUR;
  return time;
}

// The runs of this job's last slot. A run cancelled by the queue did nothing.
export function slotRuns(job, runs, now, ignoreRunId) {
  const slot = lastSlot(job.slot, now, job.weekday, job.skipWeekdays);
  return runs.filter((run) => String(run.id) !== String(ignoreRunId)
    && Date.parse(run.created_at) >= slot
    && run.conclusion !== "cancelled" && run.conclusion !== "skipped"
    && (!job.title || job.title.test(run.display_title || run.name || "")));
}
const done = (run) => run.status !== "completed" || run.conclusion === "success";

export function isMissed(job, runs, now, vars = {}) {
  if (job.switchVar && vars[job.switchVar] !== "on") return { missed: false, reason: `${job.switchVar} is not on` };
  if (now - lastSlot(job.slot, now, job.weekday, job.skipWeekdays) < GRACE_HOURS * HOUR) return { missed: false, reason: "slot is still recent" };
  const found = slotRuns(job, runs, now);
  if (!found.length) return { missed: true, reason: `no run since the ${job.slot} UTC slot` };
  if (found.some(done) || job.retry === false) return { missed: false, reason: `ran ${found[0].created_at}` };
  if (found.length >= MAX_ATTEMPTS) return { missed: false, reason: `failed ${found.length} times, no more attempts in this slot` };
  const last = Math.max(...found.map((run) => Date.parse(run.updated_at || run.created_at)));
  if (now - last < RETRY_AFTER_HOURS * HOUR) return { missed: false, reason: "failed, the next attempt comes later" };
  return { missed: true, reason: `failed ${found.length} time(s)` };
}

async function github(path, init = {}) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    ...init,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${process.env.GH_TOKEN}`, ...(init.headers || {}) },
  });
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}

async function runsOf(file) {
  return (await github(`/actions/workflows/${file}/runs?branch=main&per_page=50`)).workflow_runs || [];
}

async function pass(dry) {
  const now = Date.now();
  const vars = { BOARD_IMPORT_DAILY: process.env.BOARD_IMPORT_DAILY, PEOPLE_SCAN: process.env.PEOPLE_SCAN };
  const cache = new Map();
  for (const job of DAILY_JOBS) {
    const label = `${job.file} ${job.slot}${job.inputs.job ? ` (${job.inputs.job})` : ""}`;
    try {
      if (!cache.has(job.file)) cache.set(job.file, await runsOf(job.file));
      const runs = await markEmptyRuns(job, cache.get(job.file), now);
      const result = isMissed(job, runs, now, vars);
      if (!result.missed) { console.log(`${label}: fine, ${result.reason}.`); continue; }
      // GitHub keeps one waiting run per workflow and cancels the others, so a second start waits for a later pass.
      if (runs.some((run) => run.status !== "completed")) { console.log(`${label}: missed, but the workflow is busy. Next pass.`); continue; }
      console.log(`${label}: missed, ${result.reason}.${dry ? " (dry run)" : " Starting it."}`);
      if (!dry) {
        await github(`/actions/workflows/${job.file}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main", inputs: job.inputs }) });
      }
      runs.push({ id: "started", created_at: new Date(now).toISOString(), status: "queued", conclusion: null, display_title: `Radar ${job.inputs.job}` });
    } catch (error) {
      // One broken workflow must not stop the clock for the others.
      console.log(`::warning::${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = value("--guard");
  if (file) {
    const job = DAILY_JOBS.find((item) => item.file === file && (!value("--job") || item.inputs.job === value("--job")));
    if (!job) throw new Error(`no such daily job: ${file} ${value("--job") || ""}`);
    const now = Date.now(), runs = await runsOf(file);
    // If GitHub does not tell, the run counts as done: a second scan costs more than a late one.
    await markEmptyRuns(job, runs, now).catch((error) => console.log(`Steps not read: ${error.message}`));
    const others = slotRuns(job, runs, now, process.env.GITHUB_RUN_ID).filter(done);
    console.log(others.length ? `Skip: run ${others[0].id} (${others[0].created_at}) already did this slot of ${file}.` : `No other ${file} run since the ${job.slot} UTC slot: go on.`);
    console.log(`skip=${others.length > 0}`);
    return;
  }
  const until = Number(value("--until")) * 1000 || 0;
  for (;;) {
    console.log(`--- ${new Date().toISOString()}`);
    await pass(args.includes("--dry-run"));
    const left = until - Date.now();
    if (left <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, Math.min(left, PASS_MINUTES * 60_000)));
    if (Date.now() >= until) return;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
}
