#!/usr/bin/env node
/**
 * The weekly report: money, AI models, scheduled jobs and early signals of the last 7 days.
 * The watch (pipeline-watch.mjs) shouts when something is broken; this shows the owner that
 * the rest works, and warns before the money of the month runs out. It writes one comment a week
 * on the open issue "OH SHI weekly check". Only numbers: the issue is public. $0.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN, GITHUB_TOKEN, GITHUB_REPOSITORY, the money limits,
 *      REPORT_ONLY=1 (print, write no issue).
 */
import { appendFileSync } from "node:fs";
import { modelProblems, moneyLimits, runsOfJob, WATCHED_WORKFLOWS } from "./pipeline-watch.mjs";

const TITLE = "OH SHI weekly check";
const DAY = 86_400_000;
const FAILED_MARK = " (failed)";

/** What the month will cost when each day left costs as much as an average day of the last week. */
/** @param {{totals: {llm: number, treg: number}, recent?: Array<{kind: string, provider: string, at: string, usd: number, units: number}>}} spend */
export function moneyForecast(spend, nowMs) {
  const at = new Date(nowMs);
  const daysLeft = (Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1) - nowMs) / DAY;
  const week = (spend.recent || []).filter((row) => nowMs - Date.parse(row.at) <= 7 * DAY);
  const sum = (kind) => week.filter((row) => row.kind === kind).reduce((total, row) => total + row.usd, 0);
  return { week: { llm: sum("llm"), treg: sum("treg") }, month: { llm: spend.totals.llm + sum("llm") / 7 * daysLeft, treg: spend.totals.treg + sum("treg") / 7 * daysLeft } };
}

/** One row for each AI model and paid source of the last 7 days. */
export function modelRows(recent, nowMs) {
  const rows = new Map();
  for (const row of recent.filter((item) => nowMs - Date.parse(item.at) <= 7 * DAY)) {
    const failed = row.provider.endsWith(FAILED_MARK);
    const name = failed ? row.provider.slice(0, -FAILED_MARK.length) : row.provider;
    const found = rows.get(name) || { name, calls: 0, failed: 0, usd: 0 };
    found[failed ? "failed" : "calls"] += row.units;
    found.usd += row.usd;
    rows.set(name, found);
  }
  return [...rows.values()].sort((a, b) => b.usd - a.usd);
}

export function weeklyReport({ spend, jobs, signals }, limits, nowMs) {
  const usd = (value) => `$${value.toFixed(2)}`;
  const forecast = moneyForecast(spend, nowMs);
  const total = forecast.month.llm + forecast.month.treg;
  const attention = [
    ...(forecast.month.llm > limits.llm ? [`AI will cost about ${usd(forecast.month.llm)} this month, and the limit is ${usd(limits.llm)}. The post scans can stop before the month ends.`] : []),
    ...(total > limits.all ? [`All paid calls will cost about ${usd(total)} this month, and the limit is ${usd(limits.all)}.`] : []),
    ...modelProblems(spend.recent, nowMs),
    ...jobs.filter((job) => job.good === 0).map((job) => `${job.name}: no good run in 7 days.`),
    ...(signals && signals.week === 0 ? ["No new early signal in 7 days."] : []),
  ];
  return [
    `## Week to ${new Date(nowMs).toISOString().slice(0, 10)}`, "",
    ...(attention.length ? ["**Look at this:**", ...attention.map((line) => `- ${line}`)] : ["**All parts work, and the money lasts until the end of the month.**"]), "",
    "| Money | Last 7 days | This month | Expected for the month | Limit |", "|---|---|---|---|---|",
    `| AI | ${usd(forecast.week.llm)} | ${usd(spend.totals.llm)} | ${usd(forecast.month.llm)} | ${usd(limits.llm)} |`,
    `| Paid data | ${usd(forecast.week.treg)} | ${usd(spend.totals.treg)} | ${usd(forecast.month.treg)} | ${usd(limits.treg)} |`, "",
    "| AI model or paid source, 7 days | Calls | No usable answer | Cost |", "|---|---|---|---|",
    ...modelRows(spend.recent || [], nowMs).map((row) => `| ${row.name} | ${row.calls} | ${row.failed} | $${row.usd.toFixed(3)} |`), "",
    ...(signals ? [`Early signals: ${signals.week} posts of the last 7 days are on the site, and ${signals.all} in total. The scans follow ${signals.people} people.`, ""] : []),
    "| Scheduled job, 7 days | Good runs | Failed runs |", "|---|---|---|",
    ...jobs.map((job) => `| ${job.name} | ${job.good} | ${job.failed} |`),
  ].join("\n");
}

const base = (process.env.OH_SHI_BASE_URL || "").replace(/\/$/, "");
const repo = process.env.GITHUB_REPOSITORY || "lpbangun/oh-shi";
async function read(url, headers, init = {}) {
  const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${new URL(url).pathname}: HTTP ${response.status}`);
  return response.json();
}
const github = (path, body) => read(`https://api.github.com/repos/${repo}${path}`,
  { Accept: "application/vnd.github+json", Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "Content-Type": "application/json" },
  body && { method: "POST", body: JSON.stringify(body) });

async function main() {
  const now = Date.now(), since = new Date(now - 7 * DAY).toISOString();
  const own = { Authorization: `Bearer ${process.env.OH_SHI_INGEST_TOKEN}` };
  const [spend, people] = await Promise.all([read(`${base}/api/internal/radar/context?part=spend`, own), read(`${base}/api/internal/people`, own)]);
  const jobs = [];
  for (const workflow of WATCHED_WORKFLOWS) {
    const { workflow_runs: runs } = await github(`/actions/workflows/${workflow.file}/runs?branch=main&per_page=100&created=${encodeURIComponent(`>=${since}`)}`);
    const done = runsOfJob(workflow, runs).filter((run) => run.status === "completed");
    jobs.push({ name: workflow.name, good: done.filter((run) => run.conclusion === "success").length, failed: done.filter((run) => ["failure", "timed_out"].includes(run.conclusion)).length });
  }
  const signals = { all: people.statements.length, week: people.statements.filter((item) => item.postedAt >= since).length, people: people.pool.length };
  const text = weeklyReport({ spend, jobs, signals }, moneyLimits(process.env), now);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (process.env.REPORT_ONLY === "1") return;
  const open = (await github("/issues?state=open&per_page=100")).find((issue) => issue.title === TITLE && !issue.pull_request);
  if (open) await github(`/issues/${open.number}/comments`, { body: text });
  else await github("/issues", { title: TITLE, body: text, assignees: [repo.split("/")[0]] });
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error); process.exit(1); });
