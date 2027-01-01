#!/usr/bin/env node
/**
 * Pipeline watch: finds a silent failure before a person does.
 * It reads the live coverage API and the GitHub runs of each scheduled job,
 * and sorts what it finds (owner, 1 Jan 2027):
 *  - an alarm: the site is down, or data stops. It opens an issue at once, and GitHub sends an email.
 *  - a small fault: the work goes on. It waits for the daily summary (daily-summary.mjs).
 *  - a job board that closes is normal: the refresh closes its jobs by itself.
 * The run itself is red only when it could not write the alarm, so that one fault is not one email for each run.
 * Free: a few public reads and a few GitHub API calls.
 *
 * Env: OH_SHI_BASE_URL (default the workers.dev site), GITHUB_TOKEN, GITHUB_REPOSITORY.
 */
import { appendFileSync } from "node:fs";
import { SITE_URL } from "../../lib/connect-agent.ts";
import { quietDays, scanRests } from "../../lib/people/season.ts";
import { isGoneBoardError } from "../../lib/refresh-schedule.ts";
import { ownJob } from "../own-job.mjs";

const base = (process.env.OH_SHI_BASE_URL || "https://ohshi.lpbangun.workers.dev").replace(/\/$/, "");
const repo = process.env.GITHUB_REPOSITORY || "lpbangun/oh-shi";
const token = process.env.GITHUB_TOKEN || "";
const now = Date.now();
const hours = (iso) => (iso ? (now - Date.parse(iso)) / 3_600_000 : Infinity);

/** Each scheduled job and the longest gap since its last successful run. `small`: no data of the site stops without it. */
export const WATCHED_WORKFLOWS = [
  // The refresh job takes about a minute; its chain keeps the same run open for 4 hours and can wait in the queue.
  { file: "daily-refresh.yml", name: "Job refresh and discovery", maxHours: 9, job: "refresh" },
  // radar.yml runs several jobs, so only the runs of one job count. The old titles have the cron text (until 30 Dec 2026).
  { file: "radar.yml", name: "Raises", maxHours: 30, title: /^Radar (all-free|15 12 \* \* \*)$/ },
  { file: "headless-detect.yml", name: "Headless board detection", maxHours: 30, small: true },
  { file: "funding-stage.yml", name: "Funding stage", maxHours: 30 },
  { file: "board-list.yml", name: "Board list", maxHours: 30 },
  { file: "raise-lookup.yml", name: "Raise lookup", maxHours: 30 },
  { file: "board-import.yml", name: "Board import", maxHours: 30 },
  { file: "radar.yml", name: "LinkedIn dates (weekly)", maxHours: 8 * 24, title: /^Radar (linkedin|30 13 \* \* 1)$/ },
  // The clock starts a red scan again, three times in all. After the third the scan of that day is lost, so the alarm does not wait for the 30 h.
  { file: "people-hiring.yml", name: "LinkedIn and X hiring posts", maxHours: 30, rests: scanRests, failsInRow: 3 },
  { file: "site-shots.yml", name: "Site pictures", maxHours: 30, small: true },
  { file: "sources.yml", name: "Test of the board finders (weekly)", maxHours: 8 * 24, small: true },
];

/** Runs of the watched job only (for radar.yml: one job by its run name). */
export function runsOfJob(workflow, runs) {
  return workflow.title ? runs.filter((run) => workflow.title.test(run.display_title || run.name || "")) : runs;
}

/** Enough results for the watch: the last success and three finished results to show. */
const enoughForWatch = (results) => results.some((run) => run.status === "completed" && run.conclusion === "success")
  && results.filter((run) => run.status === "completed").length >= 3;

/**
 * Results of the one job that a workflow watches (daily-refresh.yml: refresh), newest
 * first. The job's own conclusion and time replace the run's: the chain keeps a run
 * open for 4 hours, and a queued run starts late. A queued or cancelled run without
 * that job is no try. `enough(results, index)` can stop before the older runs.
 */
export async function jobRuns(workflow, runs, jobsOf, enough = enoughForWatch) {
  if (!workflow.job) return runs;
  const results = [];
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    const jobs = await jobsOf(run);
    const job = jobs.find((item) => item.name === workflow.job);
    if (job) {
      const at = job.completed_at || job.started_at || run.run_started_at;
      results.push({ ...run, status: job.status, conclusion: job.conclusion, created_at: at, run_started_at: at });
    }
    if (enough(results, index)) break;
  }
  return results;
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

/** An issue or a comment that one of our own jobs wrote. */
export const isOurs = (item) => item.user?.login === "github-actions[bot]" && item.user.type === "Bot";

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
  const open = (await github(`/issues?state=open&per_page=100`)).find((issue) => isOurs(issue) && issue.title === ISSUE_TITLE && !issue.pull_request);
  let last = open ? open.body?.match(PROBLEMS_MARK)?.[1] ?? "" : "";
  if (open && open.comments) {
    const comments = await github(`/issues/${open.number}/comments?per_page=100`);
    const marked = comments.filter(isOurs).map((comment) => comment.body?.match(PROBLEMS_MARK)?.[1]).filter((value) => value !== undefined);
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
  return problems;
}

/** Growth that is slow, while the import and the refresh still run. No numbers that change each day, or the summary repeats. */
export function growthProblems(coverage) {
  const problems = [];
  if ((coverage.consecutiveDaysWithoutCompanyGrowth || 0) >= 2) problems.push("No new companies for 2 days or more.");
  const queue = coverage.discoveryFunnel?.queue;
  if (queue && queue.readyToProcess > 3000) problems.push("More than 3,000 companies wait in the discovery queue.");
  return problems;
}

/** The daily imports stop here (LOOKUP_MAX_OPEN_JOBS), and they stop without an error. */
export function roomProblems(openJobs, limit = Number(process.env.LOOKUP_MAX_OPEN_JOBS) || 35_000) {
  return openJobs >= limit * 0.98 ? [`The limit of ${limit} open jobs is reached, so the daily imports add no new companies.`] : [];
}

/** The Worker's own timer (every 10 minutes). GitHub's refresh hides its stop: both check the same boards. */
export function timerProblems(last, nowMs = now) {
  return [["boards", "job boards"], ["discovery", "new companies"]]
    .filter(([part]) => !(nowMs - Date.parse(last[part]) < 2 * 3_600_000))
    .map(([, work]) => `The Worker's timer for ${work} did not finish a run for more than 2 h. The GitHub refresh still does the work, more slowly.`);
}

// A failing board is checked at least every 3.5 days, so 4 more days always hold one check.
const FEWEST_BOARDS = 5, BOARD_DAYS = 7, NEXT_CHECK_DAYS = 4;
const readBoards = (boards) => boards.filter((board) => board.enabled && board.scheduled);
const sinceAt = (nowMs) => (iso) => (iso ? (nowMs - Date.parse(iso)) / 3_600_000 : Infinity);

/** Job board systems that gave nothing for a day: the jobs of many companies are not read. An alarm. */
function silentProviders(boards, nowMs) {
  const since = sinceAt(nowMs), read = readBoards(boards);
  return [...new Set(read.map((board) => board.provider))].sort().filter((provider) => {
    const own = read.filter((board) => board.provider === provider);
    return own.length >= FEWEST_BOARDS && !own.some((board) => since(board.lastSuccessfulAt) < 24);
  });
}
export const providerProblems = (boards, nowMs = now) => silentProviders(boards, nowMs).map((provider) => `No ${provider} board could be read for 24 h.`);

/**
 * Boards that still show jobs although we could not read them for a week. A board that closes is normal, and
 * the first check after the week closes its jobs. So this says only where that step did not work: a small fault.
 * The text has names and no counts, so it does not repeat.
 */
export function boardProblems(boards, nowMs = now) {
  const since = sinceAt(nowMs), outage = new Set(silentProviders(boards, nowMs));
  const checkedSince = (board) => !board.lastCheckedAt || since(board.lastSuccessfulAt) - since(board.lastCheckedAt) > BOARD_DAYS * 24
    || since(board.lastSuccessfulAt) > (BOARD_DAYS + NEXT_CHECK_DAYS) * 24;
  // A gone board with no open jobs left has nothing to report. A missing openJobCount (an older Worker) keeps it.
  const old = readBoards(boards).filter((board) => !outage.has(board.provider) && board.consecutiveFailures > 0
    && board.lastSuccessfulAt && since(board.lastSuccessfulAt) > BOARD_DAYS * 24 && checkedSince(board)
    && !(board.openJobCount === 0 && isGoneBoardError(board.lastError)));
  return old.length ? [`Boards with no good read for more than ${BOARD_DAYS} days, which still show jobs or wait for a check: ${old.map((board) => board.sourceId).sort().join(", ")}.`] : [];
}

/** One bad answer of our site is no alarm (one 503 on 1 January 2027): three tries, 20 seconds apart. */
export async function threeTries(read, waitMs = ADDRESS_WAIT_MS) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await read(); } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

async function readCoverage() {
  const response = await fetch(`${base}/api/v1/coverage`, { headers: ownJob(), signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  return body.data || body;
}

async function publicBoards() {
  const response = await fetch(`${base}/api/v1/boards`, { headers: ownJob(), signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).data.boards;
}

async function lastTimer() {
  const response = await fetch(`${base}/api/internal/radar/context?part=timer`, {
    headers: { Authorization: `Bearer ${process.env.OH_SHI_INGEST_TOKEN}` }, signal: AbortSignal.timeout(60_000),
  });
  if (response.status === 400) return null; // the Worker does not have this part yet
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * What the alarm says about one workflow's results (newest first). `onMainAt` matters only when it never succeeded.
 * @param {{ file: string, name: string, maxHours: number, rests?: (at: Date) => boolean, failsInRow?: number }} workflow
 * @param {Array<{ status: string, conclusion: string | null, run_started_at?: string }>} results
 * @param {{ now?: number, onMainAt?: string, runCount?: number }} [options]
 */
export function workflowProblems(workflow, results, { now: nowMs = now, onMainAt, runCount = results.length } = {}) {
  const done = results.filter((run) => run.status === "completed");
  const success = done.find((run) => run.conclusion === "success");
  const gap = lateHours(success?.run_started_at, success ? undefined : onMainAt, nowMs, workflow.rests);
  // A run that the queue cancelled is no try.
  const failed = failedInRowProblems(workflow, done.filter((run) => run.conclusion !== "cancelled"));
  const problems = [...failed];
  if (!failed.length && gap > workflow.maxHours) {
    problems.push(success
      ? `${workflow.name}: no successful run for more than ${workflow.maxHours} h.`
      : `${workflow.name}: on main for more than ${workflow.maxHours} h and never succeeded (${runCount} runs; 0 means the clock never started it).`);
  }
  return { done, success, gap, problems };
}

/** A job whose newest runs all failed, as many as the clock tries (failsInRow): its work of that day is lost. Runs are newest first. */
export function failedInRowProblems(workflow, done) {
  const count = workflow.failsInRow;
  if (!count || done.length < count || !done.slice(0, count).every((run) => run.conclusion === "failure")) return [];
  return [`${workflow.name}: the last ${count} runs failed, so the clock does not start it again today. Read the error line of the newest run.`];
}

/** Raises are announced on most working days. Holidays, slow seasons and weekends do not count, so silence over them is no alarm. */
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

/** The same defaults as lib/radar/spend.ts, llm.ts and treg.ts. @param {Record<string, string | undefined>} env */
export const moneyLimits = (env) => ({ all: limitFrom(env.PAID_MONTHLY_CAP_USD, 10), llm: limitFrom(env.LLM_MONTHLY_BUDGET_USD, 8), treg: limitFrom(env.TREG_MONTHLY_CAP_USD, 2) });

/**
 * Money limits that are reached. The text has no amounts that change from run to
 * run, or each run would add a comment to the alarm issue.
 */
/** @param {{llm: number, treg: number}} totals @param {Record<string, string | undefined>} env */
export function moneyProblems(totals, env = process.env) {
  const limits = moneyLimits(env);
  const until = "until the 1st of next month (UTC)";
  if (totals.llm + totals.treg >= limits.all) return [`Money limit reached: the $${limits.all} for all data and AI this month is used. The AI jobs, the X and LinkedIn post scans included, stop ${until}.`];
  const problems = [];
  if (totals.llm >= limits.llm) problems.push(`Money limit reached: the $${limits.llm} for AI this month is used. The X and LinkedIn post scans, the check of new raises and the funding stage job stop ${until}.`);
  if (totals.treg >= limits.treg) problems.push(`Money limit reached: the $${limits.treg} for paid data (Treg) this month is used. The LinkedIn dates job and the paid X search stop ${until}. Free searches go on.`);
  return problems;
}

const FAILED_MARK = " (failed)"; // the same as in lib/radar/llm.ts
const FEWEST_FAILURES = 5;
/**
 * AI models that gave no usable answer to half of their calls or more in one day.
 * The backup model does the work then, so without this line nobody sees it.
 */
/** @param {Array<{provider: string, at: string, units: number}>} recent */
export function modelProblems(recent = [], nowMs = now) {
  const calls = new Map();
  for (const row of recent) {
    if (nowMs - Date.parse(row.at) > 26 * 3_600_000) continue;
    const failed = row.provider.endsWith(FAILED_MARK);
    const name = failed ? row.provider.slice(0, -FAILED_MARK.length) : row.provider;
    const model = calls.get(name) || { all: 0, failed: 0 };
    model[failed ? "failed" : "all"] += row.units;
    calls.set(name, model);
  }
  // An answer that we cannot use is billed too, so it can stand in both rows. An error stands only in "failed".
  return [...calls].filter(([, { all, failed }]) => failed >= FEWEST_FAILURES && failed >= Math.max(all, failed) / 2).map(([name]) => name).sort()
    .map((name) => `The AI model ${name} gives errors or unusable answers. The backup model gets its work. Look at the last run of the job that uses it.`);
}

const PAUSE_DAYS = 4;
/** A limit reached in the last days of a month is a known pause (owner, 28 Dec 2026): it stands in the report and is no alarm. Earlier in the month it is one. */
export function isKnownPause(nowMs = now) {
  const day = new Date(nowMs);
  return (Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1) - nowMs) / 86_400_000 <= PAUSE_DAYS;
}

async function monthSpend() {
  const response = await fetch(`${base}/api/internal/radar/context?part=spend`, {
    headers: { Authorization: `Bearer ${process.env.OH_SHI_INGEST_TOKEN}` }, signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Counts only: names stay out of a public report. */
async function signalCounts() {
  const response = await fetch(`${base}/api/internal/people`, {
    headers: { Authorization: `Bearer ${process.env.OH_SHI_INGEST_TOKEN}` }, signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { statements, pool } = await response.json();
  const since = new Date(now - 7 * 86_400_000).toISOString();
  return { all: statements.length, week: statements.filter((item) => item.postedAt >= since).length, people: pool.length };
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

async function runJobs(run) {
  const response = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`, {
    headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub run ${run.id} jobs: HTTP ${response.status}`);
  return (await response.json()).jobs || [];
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
// must show red too, not only one that failed. The hours of a UTC day whose
// slot at 00:10 is a rest day of the job do not count.
/** @param {string | undefined} lastSuccessAt @param {string | undefined} onMainAt @param {number} [now] @param {(at: Date) => boolean} [rests] */
export function lateHours(lastSuccessAt, onMainAt, now = Date.now(), rests = () => false) {
  const since = lastSuccessAt || onMainAt;
  const time = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(time)) return Infinity;
  let counted = 0;
  for (let from = time; from < now;) {
    const to = Math.min((Math.floor(from / 86_400_000) + 1) * 86_400_000, now);
    if (!rests(new Date(Math.floor(from / 86_400_000) * 86_400_000 + 600_000))) counted += to - from;
    from = to;
  }
  return counted / 3_600_000;
}

async function main() {
  const lines = ["## Pipeline watch", ""];
  const problems = [], small = [];
  const testRun = process.env.WATCH_REPORT_ONLY === "1";
  let spend;
  /** Reads one part of our site. The text of an alarm must not change from run to run, so the error is only in the log. */
  const part = async (name, read, then) => {
    let found;
    try { found = await threeTries(read); } catch (error) {
      console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      problems.push(`${name} can't be read.`);
      return false;
    }
    then(found);
    return true;
  };
  const up = await part("The live site (its coverage page)", readCoverage, (coverage) => {
    problems.push(...coverageProblems(coverage));
    small.push(...growthProblems(coverage), ...roomProblems(coverage.verifiedOpenJobs));
    lines.push(`Open jobs ${coverage.verifiedOpenJobs}; jobs added in 24 h ${coverage.jobsAddedLast24Hours}; companies added in 1 day ${coverage.companiesAddedLast1Day}; queue waiting ${coverage.discoveryFunnel?.queue?.readyToProcess ?? "?"}; registry pending ${coverage.discoveryFunnel?.registry?.pending ?? "?"}.`, "");
  });
  problems.push(...await addressProblems());
  // When the site is down, one line says it. The other reads would only repeat it.
  if (up) {
    await part("The list of raises", newestRaise, (newest) => {
      lines.push(`Newest raise: ${newest || "none"}.`, "");
      problems.push(...raiseProblems(newest));
    });
    await part("The list of boards", publicBoards, (boards) => {
      const failing = boards.filter((board) => board.enabled && board.consecutiveFailures >= 3);
      lines.push(`Boards that failed 3 times or more: ${failing.length} of ${boards.length}${failing.length ? ` (${failing.slice(0, 40).map((board) => board.sourceId).join(", ")})` : ""}.`, "");
      problems.push(...providerProblems(boards));
      small.push(...boardProblems(boards));
    });
  }
  if (up && process.env.OH_SHI_INGEST_TOKEN) {
    await part("The time of the Worker's timer", lastTimer, (last) => { if (last) small.push(...timerProblems(last)); });
    await part("The spend of this month (paid calls stop without it)", monthSpend, (found) => {
      spend = found;
      const { totals, recent } = found;
      small.push(...modelProblems(recent));
      lines.push(`Spent this month: AI $${totals.llm.toFixed(2)}, paid data $${totals.treg.toFixed(2)}.`, "");
      const reached = moneyProblems(totals);
      if (isKnownPause()) lines.push(...reached.flatMap((line) => [`Known pause: ${line}`, ""]));
      else problems.push(...reached);
    });
    await part("The list of removal requests", removalProblems, (found) => { small.push(...found); });
  }
  lines.push("| Job | Last success (UTC) | Hours ago | Last 3 results |", "|---|---|---|---|");
  const unread = new Set();
  for (const workflow of WATCHED_WORKFLOWS) {
    const say = (...found) => (workflow.small ? small : problems).push(...found);
    let runs;
    try { runs = await lastRuns(workflow.file); } catch (error) { console.error(String(error)); unread.add(workflow.name); continue; }
    if (runs === null) { lines.push(`| ${workflow.name} | not on main | - | - |`); say(`${workflow.name}: not on main, so it never runs.`); continue; }
    let results;
    try { results = await jobRuns(workflow, runsOfJob(workflow, runs), runJobs); } catch (error) { console.error(String(error)); unread.add(workflow.name); continue; }
    const succeeded = results.some((run) => run.status === "completed" && run.conclusion === "success");
    const summary = workflowProblems(workflow, results, {
      now,
      runCount: runs.length,
      onMainAt: succeeded ? undefined : await onMainSince(workflow.file),
    });
    lines.push(`| ${workflow.name} | ${summary.success?.run_started_at || "never"} | ${Number.isFinite(summary.gap) ? summary.gap.toFixed(1) : "-"} | ${summary.done.slice(0, 3).map((run) => run.conclusion).join(", ")} |`);
    say(...summary.problems);
  }
  if (unread.size) small.push(`GitHub did not give the runs of: ${[...unread].join(", ")}.`);
  const list = (title, found) => (found.length ? ["", `### ${title}`, ...found.map((problem) => `- ${problem}`)] : []);
  lines.push(...list("Problems", problems), ...list("Small faults (daily summary)", small), ...(problems.length + small.length ? [] : ["", "No problems."]));
  const text = lines.join("\n");
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  // Writing the alarm is the one step that must not fail in silence: then the run is red.
  const write = async (name, work) => {
    try { await work(); } catch (error) { console.error(`${name} failed: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
  };
  if (spend) {
    await write("Weekly check", async () => {
      const { sendWeekly, weeklyReport } = await import("./weekly-check.mjs");
      const weekly = weeklyReport({ spend, signals: await threeTries(signalCounts) }, moneyLimits(process.env), now);
      if (testRun) console.log(weekly);
      else await sendWeekly(github, weekly, repo.split("/")[0], now);
    });
  }
  // On a pull request this is a test of the script: report, no alarm.
  if (testRun) return;
  await write("Alarm issue", () => syncIssue(problems, text));
  await write("Daily summary", async () => {
    const { sendSummary } = await import("./daily-summary.mjs");
    await sendSummary(github, small, process.env.WATCH_ASSIGNEE || repo.split("/")[0], now);
  });
}

// No top-level await: weekly-check.mjs imports this file, and would wait for it forever.
if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error); process.exit(1); });
