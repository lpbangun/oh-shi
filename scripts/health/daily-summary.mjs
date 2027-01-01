/**
 * Small faults: the work goes on, so they do not ask for a person at once. The watch (pipeline-watch.mjs)
 * writes them once a day on the open issue "OH SHI daily summary", and GitHub sends that as one email.
 * A day without a small fault sends nothing, and the same list is not sent again for a week.
 */
import { isOurs } from "./pipeline-watch.mjs";

export const SUMMARY_TITLE = "OH SHI daily summary";
const MARK = /<!-- small\n([\s\S]*?)\n-->/;
const SAME_DAYS = 7;

/** Due from 12:00 UTC (morning in the US), once a day. `posts`: the issue and its comments, oldest first. */
export function summaryDue(small, posts, nowMs) {
  const at = new Date(nowMs);
  if (!small.length || at.getUTCHours() < 12) return false;
  const last = posts.filter((post) => MARK.test(post.body || "")).at(-1);
  if (!last) return true;
  if (last.created_at.slice(0, 10) === at.toISOString().slice(0, 10)) return false;
  return last.body.match(MARK)[1] !== small.join("\n") || nowMs - Date.parse(last.created_at) >= SAME_DAYS * 86_400_000;
}

/** @param {(path: string, init?: object) => Promise<any>} github */
export async function sendSummary(github, small, owner, nowMs) {
  if (!small.length) return;
  const issue = (await github("/issues?state=open&per_page=100")).find((item) => isOurs(item) && item.title === SUMMARY_TITLE && !item.pull_request);
  // Comments come oldest first; the last week is all that the rule needs.
  const since = new Date(nowMs - (SAME_DAYS + 1) * 86_400_000).toISOString();
  const comments = issue ? await github(`/issues/${issue.number}/comments?per_page=100&since=${since}`) : [];
  if (!summaryDue(small, issue ? [issue, ...comments.filter(isOurs)] : [], nowMs)) return;
  const body = `The site and the daily jobs work. Small faults today:\n\n${small.map((line) => `- ${line}`).join("\n")}\n\n<!-- small\n${small.join("\n")}\n-->`;
  if (issue) await github(`/issues/${issue.number}/comments`, { method: "POST", body: JSON.stringify({ body }) });
  else await github("/issues", { method: "POST", body: JSON.stringify({ title: SUMMARY_TITLE, body, assignees: [owner] }) });
  console.log("Daily summary sent.");
}
