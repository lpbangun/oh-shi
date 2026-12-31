#!/usr/bin/env node
// The one clock of the daily and weekly jobs. GitHub starts its own schedules 3 to
// 7 hours late or never (24-25 Dec 2026), so the four-hour refresh chain runs this
// script all the time and starts each job soon after its slot. The jobs have no cron
// line of their own. GitHub's cron stays on three workflows: the refresh (it starts the
// chain again when it stops), the watch (an alarm that does not need the chain) and sources.yml. A daily job that
// failed is started again, at most MAX_ATTEMPTS times in one slot. $0: it only
// reads the run lists and starts workflows.
//
//   node scripts/health/start-missed-jobs.mjs            one pass
//   node scripts/health/start-missed-jobs.mjs --until 1798300000
//       a pass every 10 minutes until that time (epoch seconds)
//   node scripts/health/start-missed-jobs.mjs --dry-run  only print
//
// Env: GITHUB_REPOSITORY, GH_TOKEN, and the jobs' own switches BOARD_IMPORT_DAILY, PEOPLE_SCAN.

import { scanRests } from "../../lib/people/season.ts";

const HOUR = 3_600_000;

// A job: its slot (UTC), the inputs of a real run (some workflows make a dry
// run by default), and how to tell its run apart (Radar runs many jobs; its
// run name says which). weekday: 1 = only on Mondays. rests: tells for a slot time if the job has a day off.
export const DAILY_JOBS = [
  { file: "headless-detect.yml", slot: "05:45", inputs: {} },
  { file: "board-list.yml", slot: "08:00", inputs: {} },
  // A second slot after all-free (12:15) and free-check (14:30) looks up the day's new raises before the site pictures (17:40).
  ...["10:20", "15:30"].map((slot) => ({ file: "raise-lookup.yml", slot, inputs: {} })),
  { file: "board-import.yml", slot: "09:00", inputs: { write: "on" }, switchVar: "BOARD_IMPORT_DAILY" },
  { file: "radar.yml", slot: "12:15", inputs: { job: "all-free" }, title: /^Radar all-free$/ },
  // The second news search of the day; the first is part of all-free.
  { file: "radar.yml", slot: "00:50", inputs: { job: "news-search" }, title: /^Radar news-search$/ },
  { file: "radar.yml", slot: "13:30", weekday: 1, inputs: { job: "linkedin" }, title: /^Radar linkedin$/ },
  { file: "radar.yml", slot: "14:30", inputs: { job: "free-check" }, title: /^Radar free-check$/ },
  { file: "funding-stage.yml", slot: "14:40", inputs: { mode: "write" } },
  // No scan on weekends and US federal holidays (US Eastern date). The next scan reads the days in between.
  { file: "people-hiring.yml", slot: "00:10", rests: scanRests, inputs: { dry_run: "false" }, switchVar: "PEOPLE_SCAN" },
  // Two slots a day for the site pictures and four for the watch; each slot is checked on its own.
  ...["05:40", "17:40"].map((slot) => ({ file: "site-shots.yml", slot, inputs: {} })),
  // A red watch is a true answer, so it is never started again.
  ...["00:40", "06:40", "12:40", "18:40"].map((slot) => ({ file: "pipeline-watch.yml", slot, inputs: {}, retry: false })),
];
/** A job starts this long after its slot, so a start by hand or by GitHub's cron at the slot is not doubled. */
export const GRACE_HOURS = 0.25;
export const MAX_ATTEMPTS = 3;
export const RETRY_AFTER_HOURS = 1;
const PASS_MINUTES = 10;

// The last slot time at or before now.
/** @param {string} slot @param {number} now @param {number} [weekday] @param {(at: Date) => boolean} [rests] */
export function lastSlot(slot, now, weekday, rests = () => false) {
  const [hour, minute] = slot.split(":").map(Number);
  const day = new Date(now);
  let time = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute);
  if (time > now) time -= 24 * HOUR;
  while ((weekday !== undefined && new Date(time).getUTCDay() !== weekday) || rests(new Date(time))) time -= 24 * HOUR;
  return time;
}

// The runs of this job's last slot. A run cancelled by the queue did nothing.
export function slotRuns(job, runs, now) {
  const slot = lastSlot(job.slot, now, job.weekday, job.rests);
  return runs.filter((run) => Date.parse(run.created_at) >= slot
    && run.conclusion !== "cancelled" && run.conclusion !== "skipped"
    && (!job.title || job.title.test(run.display_title || run.name || "")));
}
const done = (run) => run.status !== "completed" || run.conclusion === "success";

export function isMissed(job, runs, now, vars = {}) {
  if (job.switchVar && vars[job.switchVar] !== "on") return { missed: false, reason: `${job.switchVar} is not on` };
  if (now - lastSlot(job.slot, now, job.weekday, job.rests) < GRACE_HOURS * HOUR) return { missed: false, reason: "slot is still recent" };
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
      const runs = cache.get(job.file);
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
