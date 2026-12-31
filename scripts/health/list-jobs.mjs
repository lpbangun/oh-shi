#!/usr/bin/env node
/**
 * Every scheduled job, its last good run and its recent failures. Read-only and free.
 *
 *   pnpm jobs              the last 48 hours
 *   pnpm jobs --hours=168  the last week
 *
 * The list comes from the clock (DAILY_JOBS in start-missed-jobs.mjs) and the cron lines
 * in .github/workflows, so a new job shows by itself. Radar runs many jobs in one workflow; each of them has its own line here.
 * It uses the `gh` command when there is one, else GITHUB_TOKEN or no sign-in.
 */
import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { promisify } from "node:util";
import { WATCHED_WORKFLOWS, jobRuns } from "./pipeline-watch.mjs";
import { DAILY_JOBS } from "./start-missed-jobs.mjs";

const call = promisify(execFile);
const repo = process.env.GITHUB_REPOSITORY || "lpbangun/oh-shi";
const hours = Number(process.argv.find((arg) => arg.startsWith("--hours="))?.slice(8) || 48);
if (!(hours > 0)) throw new Error("--hours needs a number above 0.");

/** The scheduled workflows in a folder: file, name and the jobs that the clock starts in it. */
export function scheduledWorkflows(folder = ".github/workflows") {
  return readdirSync(folder).filter((file) => /\.ya?ml$/.test(file)).sort().flatMap((file) => {
    const text = readFileSync(`${folder}/${file}`, "utf8");
    const jobs = DAILY_JOBS.filter((job) => job.file === file).map((job) => job.inputs.job).filter(Boolean);
    const scheduled = /^ {2}schedule:/m.test(text) || DAILY_JOBS.some((job) => job.file === file);
    return scheduled ? [{ file, name: text.match(/^name:\s*(.+)$/m)?.[1].trim() || file, jobs }] : [];
  });
}

/** One line for each kind of run: Radar names its runs "Radar <job>". */
export function groupRuns(workflow, runs) {
  if (workflow.file !== "radar.yml") return [{ label: workflow.name, runs }];
  const groups = new Map(workflow.jobs.map((job) => [`Radar ${job}`, []]));
  for (const run of runs) {
    const title = run.display_title || workflow.name;
    groups.set(title, [...(groups.get(title) || []), run]);
  }
  return [...groups].map(([label, list]) => ({ label, runs: list }));
}

async function get(path) {
  try {
    return JSON.parse((await call("gh", ["api", path], { maxBuffer: 64_000_000 })).stdout);
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error(error.stderr || error.message);
  }
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}`);
  return response.json();
}

/** A run can stay open for hours after its work failed (the refresh waits to start the next one). */
async function settle(run) {
  if (run.status !== "in_progress") return run;
  const { jobs } = await get(`repos/${repo}/actions/runs/${run.id}/jobs`);
  return jobs.some((job) => job.conclusion === "failure") ? { ...run, conclusion: "failure" } : run;
}

async function main() {
  const now = Date.now();
  const watched = new Set(WATCHED_WORKFLOWS.map((workflow) => workflow.file));
  const watchByFile = new Map(WATCHED_WORKFLOWS.map((workflow) => [workflow.file, workflow]));
  const ago = (iso) => `${((now - Date.parse(iso)) / 3_600_000).toFixed(1)} h ago`;
  const workflows = scheduledWorkflows();
  const lists = await Promise.all(workflows.map(async ({ file }) => {
    try {
      const { workflow_runs: runs } = await get(`repos/${repo}/actions/workflows/${file}/runs?branch=main&per_page=100`);
      const watch = watchByFile.get(file);
      if (watch?.job) {
        // daily-refresh.yml: the refresh job finishes in a minute while its chain keeps the run open for hours.
        const lastRecent = runs.findLastIndex((run) => now - Date.parse(run.created_at) < hours * 3_600_000);
        return await jobRuns(watch, runs, async (run) => (await get(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).jobs || [],
          (results, index) => index >= lastRecent && results.some((result) => result.status === "completed" && result.conclusion === "success"));
      }
      return await Promise.all(runs.map(settle));
    } catch (error) {
      return String(error.message).trim();
    }
  }));
  console.log(`Runs on main in the last ${hours} h. Times in UTC.\n`);
  console.log("| Job | Workflow | Last success | Good | Failed | Last failed run | Watched |\n|---|---|---|---|---|---|---|");
  workflows.forEach((workflow, index) => {
    const runs = lists[index];
    const watch = watched.has(workflow.file) ? "yes" : "NO";
    if (typeof runs === "string") return console.log(`| ${workflow.name} | ${workflow.file} | cannot read: ${runs} | | | | ${watch} |`);
    for (const group of groupRuns(workflow, runs)) {
      const recent = group.runs.filter((run) => now - Date.parse(run.created_at) < hours * 3_600_000);
      const good = group.runs.find((run) => run.conclusion === "success");
      const bad = recent.filter((run) => ["failure", "timed_out", "startup_failure"].includes(run.conclusion));
      console.log(`| ${group.label} | ${workflow.file} | ${good ? ago(good.created_at) : runs.length < 100 ? "never" : "not in the last 100 runs"} | ${recent.filter((run) => run.conclusion === "success").length} | ${bad.length} | ${bad[0]?.html_url || ""} | ${watch} |`);
    }
  });
  console.log("\nWatched = pipeline-watch.mjs turns red when the workflow has no good run for too long. In radar.yml it watches the jobs all-free and linkedin.");
  console.log("The refresh chain starts the jobs (start-missed-jobs.mjs). A job with an off switch runs only when its repository variable is on (docs/agent-map.md).");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
