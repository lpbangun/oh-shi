/**
 * The Monday report of the watch (pipeline-watch.mjs): money, AI models and early signals of the last
 * 7 days, as one comment on the open issue "OH SHI weekly check". It warns before the money of the
 * month runs out. Only numbers: the issue is public. The table of jobs is in each watch run.
 */
import { modelProblems } from "./pipeline-watch.mjs";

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

export function weeklyReport({ spend, signals }, limits, nowMs) {
  const usd = (value) => `$${value.toFixed(2)}`;
  const forecast = moneyForecast(spend, nowMs);
  const total = forecast.month.llm + forecast.month.treg;
  const attention = [
    ...(forecast.month.llm > limits.llm ? [`AI will cost about ${usd(forecast.month.llm)} this month, and the limit is ${usd(limits.llm)}. The post scans can stop before the month ends.`] : []),
    ...(total > limits.all ? [`All paid calls will cost about ${usd(total)} this month, and the limit is ${usd(limits.all)}.`] : []),
    ...modelProblems(spend.recent, nowMs),
    ...(signals && signals.week === 0 ? ["No new early signal in 7 days."] : []),
  ];
  return [
    `## Week to ${new Date(nowMs).toISOString().slice(0, 10)}`, "",
    ...(attention.length ? ["**Look at this:**", ...attention.map((line) => `- ${line}`)] : ["**The AI models work, and the money lasts until the end of the month.**"]), "",
    "| Money | Last 7 days | This month | Expected for the month | Limit |", "|---|---|---|---|---|",
    `| AI | ${usd(forecast.week.llm)} | ${usd(spend.totals.llm)} | ${usd(forecast.month.llm)} | ${usd(limits.llm)} |`,
    `| Paid data | ${usd(forecast.week.treg)} | ${usd(spend.totals.treg)} | ${usd(forecast.month.treg)} | ${usd(limits.treg)} |`, "",
    "| AI model or paid source, 7 days | Calls | No usable answer | Cost |", "|---|---|---|---|",
    ...modelRows(spend.recent || [], nowMs).map((row) => `| ${row.name} | ${row.calls} | ${row.failed} | $${row.usd.toFixed(3)} |`), "",
    ...(signals ? [`Early signals: ${signals.week} posts of the last 7 days are on the site, and ${signals.all} in total. The scans follow ${signals.people} people.`, ""] : []),
  ].join("\n");
}

/** Due on Monday from 12:00 UTC (morning in the US), once. `issue` is the open issue, `comments` its comments of today. */
export function isDue(nowMs, issue, comments) {
  const at = new Date(nowMs);
  return at.getUTCDay() === 1 && at.getUTCHours() >= 12 && !comments.length && issue?.created_at.slice(0, 10) !== at.toISOString().slice(0, 10);
}

/** @param {(path: string, init?: object) => Promise<any>} github */
export async function sendWeekly(github, text, owner, nowMs) {
  const issue = (await github("/issues?state=open&per_page=100")).find((item) => item.title === TITLE && !item.pull_request);
  const today = `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`;
  const comments = issue ? await github(`/issues/${issue.number}/comments?since=${today}`) : [];
  if (!isDue(nowMs, issue, comments)) return;
  if (issue) await github(`/issues/${issue.number}/comments`, { method: "POST", body: JSON.stringify({ body: text }) });
  else await github("/issues", { method: "POST", body: JSON.stringify({ title: TITLE, body: text, assignees: [owner] }) });
  console.log("Weekly check sent.");
}
