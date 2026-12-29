#!/usr/bin/env node
/**
 * Pipeline watch: finds a silent failure before a person does.
 * It reads the live coverage API and the GitHub runs of each scheduled job,
 * and fails (red run) when a job has not run, has not succeeded, or has
 * added nothing for too long. Free: a few public reads and a few GitHub API calls.
 *
 * Env: OH_SHI_BASE_URL (default the workers.dev site), GITHUB_TOKEN, GITHUB_REPOSITORY.
 */
import { appendFileSync } from "node:fs";
import { SITE_URL } from "../../lib/connect-agent.ts";
import { quietDays } from "../../lib/people/season.ts";
import { ownJob } from "../own-job.mjs";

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
  // radar.yml runs news search every 3 h, so only the runs of one job count.
  { file: "radar.yml", name: "X posts", maxHours: 30, skipWeekday: 6, title: /^Radar (x|0 13 \* \* \*)$/ },
  { file: "radar.yml", name: "LinkedIn dates (weekly)", maxHours: 8 * 24, title: /^Radar (linkedin|30 13 \* \* 1)$/ },
  { file: "people-hiring.yml", name: "LinkedIn and X hiring posts", maxHours: 30, skipWeekday: 0 },
  { file: "site-shots.yml", name: "Site pictures", maxHours: 30 },
];

/** Runs of the watched job only (for radar.yml: one job by its run name). */
export function runsOfJob(workflow, runs) {
  return workflow.title ? runs.filter((run) => workflow.title.test(run.display_title || run.name || "")) : runs;
}

export const ISSUE_TITLE = "OH SHI pipeline is red";

/**
 * What to do with the alarm issue: open one when red, add a comment when the
 * problems change, close it when green. One issue per fault, not one per run.
 */
export function issueAction(problems, openIssue, lastProblems) {
  const key = problems.join("\n");
  if (!problems.length) return openIssue ? "close" : "none";
  if (!openIssue) return "open";
  return key === lastProblems ? "none" : "comment";
}

const PROBLEMS_MARK = /<!-- problems\n([\s\S]*?)\n-->/;

async function github(path, init = {}) {
  const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}

// The alarm: a GitHub issue assigned to the owner sends an email and a phone
// notice at no cost (red for 15 h unseen, 25-26 Dec 2026).
async function syncIssue(problems, text) {
  const open = (await github(`/issues?state=open&per_page=100`)).find((issue) => issue.title === ISSUE_TITLE && !issue.pull_request);
  let last = open ? open.body?.match(PROBLEMS_MARK)?.[1] ?? "" : "";
  if (open && open.comments) {
    const comments = await github(`/issues/${open.number}/comments?per_page=100`);
    const marked = comments.map((comment) => comment.body?.match(PROBLEMS_MARK)?.[1]).filter((value) => value !== undefined);
    if (marked.length) last = marked[marked.length - 1];
  }
  const action = issueAction(problems, open, last);
  const run = process.env.GITHUB_RUN_ID ? `https://github.com/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : "";
  const body = `${text}\n\n${run ? `Run: ${run}\n` : ""}<!-- problems\n${problems.join("\n")}\n-->`;
  const assignee = process.env.WATCH_ASSIGNEE || repo.split("/")[0];
  if (action === "open") await github(`/issues`, { method: "POST", body: JSON.stringify({ title: ISSUE_TITLE, body, assignees: [assignee] }) });
  if (action === "comment") await github(`/issues/${open.number}/comments`, { method: "POST", body: JSON.stringify({ body: `The problems changed.\n\n${body}` }) });
  if (action === "close") {
    await github(`/issues/${open.number}/comments`, { method: "POST", body: JSON.stringify({ body: `Green again: no problems.${run ? ` Run: ${run}` : ""}` }) });
    await github(`/issues/${open.number}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
  }
  console.log(`Alarm issue: ${action}${open ? ` (#${open.number})` : ""}.`);
}

const ADDRESS_WAIT_MS = 20_000;
/**
 * The public address must show the same Worker as workers.dev, which the jobs use.
 * Another host had this address until 28 Dec 2026, and a lost domain or DNS record
 * shows here too. Three tries, because a deploy reaches both addresses seconds apart.
 * No token in these requests: the address can be in other hands at that moment.
 */
export async function addressProblems(site = SITE_URL, compareWith = base, get = fetch, waitMs = ADDRESS_WAIT_MS) {
  const version = async (origin) => {
    try {
      const response = await get(`${origin}/api/v1/coverage`, { signal: AbortSignal.timeout(20_000) });
      return response.ok ? (await response.json()).deployed_sha || null : null;
    } catch { return null; }
  };
  let shown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, waitMs));
    const [there, here] = await Promise.all([version(site), version(compareWith)]);
    if (!here) shown = "unknown"; // The other checks report that the Worker itself does not answer.
    else if (there === here) return [];
    else shown = there ? "another site" : "no answer";
  }
  if (shown === "unknown") return [];
  return [`${site} does not show our site (${shown === "no answer" ? "it gives an error or no answer" : "it shows another version or another site"}), but the Worker works on its workers.dev address. See "The public address" in docs/agent-map.md.`];
}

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

/** Raises are announced on most working days. Holidays, slow seasons and Saturdays do not count, so silence over them is no alarm. */
const RAISE_QUIET_DAYS = 4;
export function raiseProblems(newestAnnouncedOn, nowMs = now) {
  const newest = Date.parse(`${newestAnnouncedOn}T23:59:59Z`);
  if (Number.isFinite(newest) && quietDays(new Date(newest), new Date(nowMs)) <= RAISE_QUIET_DAYS) return [];
  return [`No new raise since ${newestAnnouncedOn || "30 days"}: more than ${RAISE_QUIET_DAYS} normal days. Look at the raise sources in the runs of radar.yml.`];
}

async function newestRaise() {
  const response = await fetch(`${base}/api/v1/raises?limit=1`, { headers: ownJob(), signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).data.raises[0]?.announced_on;
}

const limitFrom = (value, fallback) => (value?.trim() && Number.isFinite(Number(value)) ? Number(value) : fallback);

/**
 * Money limits that are reached. The text has no amounts that change from run to
 * run, or each run would add a comment to the alarm issue.
 */
/** @param {{llm: number, treg: number}} totals @param {Record<string, string | undefined>} env */
export function moneyProblems(totals, env = process.env) {
  const limits = { all: limitFrom(env.PAID_MONTHLY_CAP_USD, 5), llm: limitFrom(env.LLM_MONTHLY_BUDGET_USD, 3), treg: limitFrom(env.TREG_MONTHLY_CAP_USD, 2) };
  const until = "until the 1st of next month (UTC)";
  if (totals.llm + totals.treg >= limits.all) return [`Money limit reached: the $${limits.all} for all data and AI this month is used. The AI jobs, the X and LinkedIn post scans included, stop ${until}.`];
  const problems = [];
  if (totals.llm >= limits.llm) problems.push(`Money limit reached: the $${limits.llm} for AI this month is used. The X and LinkedIn post scans, the check of new raises and the funding stage job stop ${until}.`);
  if (totals.treg >= limits.treg) problems.push(`Money limit reached: the $${limits.treg} for paid data (Treg) this month is used. The LinkedIn dates job and the paid X search stop ${until}. Free searches go on.`);
  return problems;
}

async function monthTotals() {
  const response = await fetch(`${base}/api/internal/radar/context?part=spend`, {
    headers: { Authorization: `Bearer ${process.env.OH_SHI_INGEST_TOKEN}` }, signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).totals;
}

/** Only the number: this log and the alarm issue are public, and a request names a person. The text has no number, so the alarm does not repeat. */
async function removalProblems() {
  const response = await fetch(`${base}/api/internal/removals?view=count`, {
    headers: { Authorization: `Bearer ${process.env.OH_SHI_INGEST_TOKEN}` }, signal: AbortSignal.timeout(60_000),
  });
  if (response.status === 404) return []; // the site does not have this route yet
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { waiting, many_hidden: manyHidden } = await response.json();
  return [
    ...(waiting > 0 ? ["A request from the page /removal waits for an answer. Read it in the live database, table removal_requests, and never copy it here."] : []),
    ...(manyHidden ? ["The page /removal hid several people in one day. Read table removal_requests in the live database: each person is deleted after 7 days, and a false request can be refused before that."] : []),
  ];
}

async function lastRuns(file) {
  const response = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${file}/runs?branch=main&per_page=100`, {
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
// must show red too, not only one that failed. The hours of a UTC weekday on
// which the job rests do not count.
export function lateHours(lastSuccessAt, onMainAt, now = Date.now(), skipWeekday = -1) {
  const since = lastSuccessAt || onMainAt;
  const time = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(time)) return Infinity;
  let counted = 0;
  for (let from = time; from < now;) {
    const to = Math.min((Math.floor(from / 86_400_000) + 1) * 86_400_000, now);
    if (new Date(from).getUTCDay() !== skipWeekday) counted += to - from;
    from = to;
  }
  return counted / 3_600_000;
}

async function main() {
  const lines = ["## Pipeline watch", ""];
  const problems = [];
  const coverageResponse = await fetch(`${base}/api/v1/coverage`, { headers: ownJob(), signal: AbortSignal.timeout(60_000) });
  if (!coverageResponse.ok) problems.push(`Coverage API HTTP ${coverageResponse.status}.`);
  else {
    const body = await coverageResponse.json();
    const coverage = body.data || body;
    problems.push(...coverageProblems(coverage));
    lines.push(`Open jobs ${coverage.verifiedOpenJobs}; jobs added in 24 h ${coverage.jobsAddedLast24Hours}; companies added in 1 day ${coverage.companiesAddedLast1Day}; queue waiting ${coverage.discoveryFunnel?.queue?.readyToProcess ?? "?"}; registry pending ${coverage.discoveryFunnel?.registry?.pending ?? "?"}.`, "");
  }
  problems.push(...await addressProblems());
  try {
    const newest = await newestRaise();
    lines.push(`Newest raise: ${newest || "none"}.`, "");
    problems.push(...raiseProblems(newest));
  } catch (error) { problems.push(`The list of raises can't be read (${error.message}).`); }
  if (process.env.OH_SHI_INGEST_TOKEN) {
    try {
      const totals = await monthTotals();
      lines.push(`Spent this month: AI $${totals.llm.toFixed(2)}, paid data $${totals.treg.toFixed(2)}.`, "");
      problems.push(...moneyProblems(totals));
    } catch (error) { problems.push(`The spend of this month can't be read (${error.message}), so paid calls stop.`); }
    try { problems.push(...await removalProblems()); } catch (error) { problems.push(`The removal requests can't be read (${error.message}).`); }
  }
  lines.push("| Job | Last success (UTC) | Hours ago | Last 3 results |", "|---|---|---|---|");
  for (const workflow of WATCHED_WORKFLOWS) {
    let runs;
    try { runs = await lastRuns(workflow.file); } catch (error) { problems.push(`${workflow.name}: ${String(error)}`); continue; }
    if (runs === null) { lines.push(`| ${workflow.name} | not on main | - | - |`); problems.push(`${workflow.name}: not on main, so it never runs.`); continue; }
    const done = runsOfJob(workflow, runs).filter((run) => run.status === "completed");
    const success = done.find((run) => run.conclusion === "success");
    const gap = lateHours(success?.run_started_at, success ? undefined : await onMainSince(workflow.file), now, workflow.skipWeekday);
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
  // On a pull request this is a test of the script: report, do not fail, no alarm.
  if (process.env.WATCH_REPORT_ONLY === "1") return;
  try { await syncIssue(problems, text); } catch (error) { console.error(`Alarm issue failed: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
  if (problems.length) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
