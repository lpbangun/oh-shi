#!/usr/bin/env node
/**
 * Pipeline watch: finds a silent failure before a person does.
 * It reads the live coverage API and the GitHub runs of each scheduled job,
 * and fails (red run) when a job has not run, has not succeeded, or has
 * added nothing for too long. Free: two public reads and a few GitHub API calls.
 *
 * Env: OH_SHI_BASE_URL (default the workers.dev site), GITHUB_TOKEN, GITHUB_REPOSITORY.
 */
import { appendFileSync } from "node:fs";

const base = (process.env.OH_SHI_BASE_URL || "https://ohshi.lpbangun.workers.dev").replace(/\/$/, "");
const repo = process.env.GITHUB_REPOSITORY || "lpbangun/oh-shi";
const token = process.env.GITHUB_TOKEN || "";
const now = Date.now();
const hours = (iso) => (iso ? (now - Date.parse(iso)) / 3_600_000 : Infinity);

/** Each scheduled job and the longest gap since its last successful run. */
export const WATCHED_WORKFLOWS = [
  { file: "daily-refresh.yml", name: "Job refresh and discovery", maxHours: 9 },
  { file: "radar.yml", name: "Raises and X signals", maxHours: 30 },
  { file: "daily-funding-discovery.yml", name: "Funding discovery", maxHours: 30 },
  { file: "headless-detect.yml", name: "Headless board detection", maxHours: 30 },
  { file: "funding-stage.yml", name: "Funding stage", maxHours: 30 },
  { file: "board-list.yml", name: "Board list", maxHours: 30 },
  { file: "raise-lookup.yml", name: "Raise lookup", maxHours: 30 },
  { file: "board-import.yml", name: "Board import", maxHours: 30 },
];

/** Limits on the live numbers. */
export function coverageProblems(coverage, nowMs = now) {
  const age = (iso) => (iso ? (nowMs - Date.parse(iso)) / 3_600_000 : Infinity);
  const problems = [];
  if (age(coverage.lastCanonicalRefresh) > 9) problems.push(`Last job refresh ${coverage.lastCanonicalRefresh || "never"} (more than 9 h ago).`);
  if (age(coverage.lastDiscoveryRun) > 9) problems.push(`Last discovery run ${coverage.lastDiscoveryRun || "never"} (more than 9 h ago).`);
  if (!(coverage.jobsAddedLast24Hours > 0)) problems.push("No new jobs in 24 h.");
  if ((coverage.consecutiveDaysWithoutCompanyGrowth || 0) >= 2) problems.push(`No new companies for ${coverage.consecutiveDaysWithoutCompanyGrowth} days.`);
  const queue = coverage.discoveryFunnel?.queue;
  if (queue && queue.readyToProcess > 3000) problems.push(`Discovery queue has ${queue.readyToProcess} companies waiting (more than 3,000).`);
  return problems;
}

async function lastRuns(file) {
  const response = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${file}/runs?branch=main&per_page=10`, {
    headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub ${file}: HTTP ${response.status}`);
  return (await response.json()).workflow_runs || [];
}

// When the workflow reached main (a job that never succeeded is late once
// it has been on main longer than its limit).
async function onMainSince(file) {
  const response = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${file}`, {
    headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return response.ok ? (await response.json()).created_at : undefined;
}

// Hours since the last success; with no success, hours since the workflow
// reached main. A scheduled job that never ran (GitHub skipped its slot)
// must show red too, not only one that failed.
export function lateHours(lastSuccessAt, onMainAt, now = Date.now()) {
  const since = lastSuccessAt || onMainAt;
  const time = since ? Date.parse(since) : NaN;
  return Number.isFinite(time) ? (now - time) / 3_600_000 : Infinity;
}

async function main() {
  const lines = ["## Pipeline watch", ""];
  const problems = [];
  const coverageResponse = await fetch(`${base}/api/v1/coverage`, { signal: AbortSignal.timeout(60_000) });
  if (!coverageResponse.ok) problems.push(`Coverage API HTTP ${coverageResponse.status}.`);
  else {
    const body = await coverageResponse.json();
    const coverage = body.data || body;
    problems.push(...coverageProblems(coverage));
    lines.push(`Open jobs ${coverage.verifiedOpenJobs}; jobs added in 24 h ${coverage.jobsAddedLast24Hours}; companies added in 1 day ${coverage.companiesAddedLast1Day}; queue waiting ${coverage.discoveryFunnel?.queue?.readyToProcess ?? "?"}; registry pending ${coverage.discoveryFunnel?.registry?.pending ?? "?"}.`, "");
  }
  lines.push("| Job | Last success (UTC) | Hours ago | Last 3 results |", "|---|---|---|---|");
  for (const workflow of WATCHED_WORKFLOWS) {
    let runs;
    try { runs = await lastRuns(workflow.file); } catch (error) { problems.push(`${workflow.name}: ${String(error)}`); continue; }
    if (runs === null) { lines.push(`| ${workflow.name} | not on main | - | - |`); problems.push(`${workflow.name}: not on main, so it never runs.`); continue; }
    const done = runs.filter((run) => run.status === "completed");
    const success = done.find((run) => run.conclusion === "success");
    const gap = lateHours(success?.run_started_at, success ? undefined : await onMainSince(workflow.file));
    lines.push(`| ${workflow.name} | ${success?.run_started_at || "never"} | ${Number.isFinite(gap) ? gap.toFixed(1) : "-"} | ${done.slice(0, 3).map((run) => run.conclusion).join(", ")} |`);
    if (gap > workflow.maxHours) {
      problems.push(success
        ? `${workflow.name}: no successful run for more than ${workflow.maxHours} h.`
        : `${workflow.name}: on main for more than ${workflow.maxHours} h and never succeeded (${runs.length} runs; 0 means GitHub never started its schedule).`);
    }
  }
  lines.push("", problems.length ? "### Problems" : "No problems.", ...problems.map((problem) => `- ${problem}`));
  const text = lines.join("\n");
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  // On a pull request this is a test of the script: report, do not fail.
  if (problems.length && process.env.WATCH_REPORT_ONLY !== "1") process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
