#!/usr/bin/env node
// Starts the daily jobs that GitHub did not start. GitHub drops or delays
// scheduled runs (24 Dec 2026: Board list due 09:10 UTC started 16:26, Board
// import and four Radar slots never started). The four-hour refresh chain
// starts itself, so it calls this script once a cycle. $0: it only reads the
// run list and starts a workflow when its daily run is missing.
//
//   node scripts/health/start-missed-jobs.mjs            start missed jobs
//   node scripts/health/start-missed-jobs.mjs --dry-run  only print
//   node scripts/health/start-missed-jobs.mjs --guard board-import.yml
//       exit 0 and print "skip=true" when the daily run of that workflow already
//       ran (for the job itself, so one day never gets two imports).
//
// Env: GITHUB_REPOSITORY, GH_TOKEN, BOARD_IMPORT_DAILY (the job's own switch).

const HOUR = 3_600_000;

// A daily job: its slot (UTC), how long after the slot it counts as missed,
// and how to tell its run apart (Radar runs many jobs; its run name says which).
export const DAILY_JOBS = [
  { file: "board-list.yml", slot: "09:10", inputs: {} },
  { file: "board-import.yml", slot: "12:30", inputs: { write: "on" }, switchVar: "BOARD_IMPORT_DAILY" },
  { file: "radar.yml", slot: "12:15", inputs: { job: "all-free" }, title: /^Radar (all-free|15 12 \* \* \*)$/ },
  { file: "radar.yml", slot: "13:00", inputs: { job: "x" }, title: /^Radar (x|0 13 \* \* \*)$/ },
  { file: "radar.yml", slot: "14:30", inputs: { job: "free-check" }, title: /^Radar (free-check|30 14 \* \* \*)$/ },
  // Site pictures run four times a day; each slot is checked on its own.
  ...["05:40", "11:40", "17:40", "23:40"].map((slot) => ({ file: "site-shots.yml", slot, inputs: {} })),
];
export const GRACE_HOURS = 1;
export const WINDOW_HOURS = 20;

// The last slot time at or before now.
export function lastSlot(slot, now) {
  const [hour, minute] = slot.split(":").map(Number);
  const day = new Date(now);
  let time = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute);
  if (time > now) time -= 24 * HOUR;
  return time;
}

// Runs that count as "the daily run": started (any result, also queued or
// running) within WINDOW_HOURS, and of the right kind.
export function dailyRuns(job, runs, now, ignoreRunId) {
  return runs.filter((run) => String(run.id) !== String(ignoreRunId)
    && now - Date.parse(run.created_at) < WINDOW_HOURS * HOUR
    && run.conclusion !== "cancelled" && run.conclusion !== "skipped"
    && (!job.title || job.title.test(run.display_title || run.name || "")));
}

// Start the job when its slot passed more than GRACE_HOURS ago and no daily
// run exists. Never when its own switch is off.
export function isMissed(job, runs, now, vars = {}) {
  if (job.switchVar && vars[job.switchVar] !== "on") return { missed: false, reason: `${job.switchVar} is not on` };
  const slot = lastSlot(job.slot, now);
  if (now - slot < GRACE_HOURS * HOUR) return { missed: false, reason: "slot is still recent" };
  const found = dailyRuns(job, runs, now).filter((run) => Date.parse(run.created_at) >= slot - 2 * HOUR);
  if (found.length) return { missed: false, reason: `ran ${found[0].created_at}` };
  return { missed: true, reason: `no run since the ${job.slot} UTC slot` };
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

async function main() {
  const args = process.argv.slice(2);
  const now = Date.now();
  const guard = args.indexOf("--guard");
  if (guard >= 0) {
    const file = args[guard + 1];
    const job = DAILY_JOBS.find((item) => item.file === file);
    const others = dailyRuns(job, await runsOf(file), now, process.env.GITHUB_RUN_ID)
      .filter((run) => run.conclusion === "success" || run.status !== "completed");
    const skip = others.length > 0;
    console.log(skip ? `Skip: run ${others[0].id} (${others[0].created_at}) already did today's ${file}.` : `No other ${file} run in ${WINDOW_HOURS} h: go on.`);
    console.log(`skip=${skip}`);
    return;
  }
  const dry = args.includes("--dry-run");
  const vars = { BOARD_IMPORT_DAILY: process.env.BOARD_IMPORT_DAILY };
  const cache = new Map();
  for (const job of DAILY_JOBS) {
    if (!cache.has(job.file)) cache.set(job.file, await runsOf(job.file));
    const result = isMissed(job, cache.get(job.file), now, vars);
    const label = `${job.file} ${job.slot}${job.inputs.job ? ` (${job.inputs.job})` : ""}`;
    if (!result.missed) { console.log(`${label}: fine, ${result.reason}.`); continue; }
    console.log(`${label}: missed, ${result.reason}.${dry ? " (dry run)" : " Starting it."}`);
    if (!dry) {
      await github(`/actions/workflows/${job.file}/dispatches`, {
        method: "POST",
        body: JSON.stringify({ ref: "main", inputs: job.inputs }),
      });
    }
    // A later slot of the same job (site pictures) must not start it a second time.
    if (!job.title) cache.get(job.file).push({ id: "started", created_at: new Date(now).toISOString(), status: "queued", conclusion: null });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
}
