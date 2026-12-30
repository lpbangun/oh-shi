/**
 * Pages of other sites can be broken: tags that never close, very long runs of
 * spaces. The reading rules of this project are regular expressions, and they
 * start again at each tag. This file keeps the work small for any page.
 */
const LONGEST_TAG = 5_000;
/** Characters that all rules together may read again. A normal page of 2 MB needs less than 5% of this. */
const WORK_LIMIT = 200_000_000;
const PAIRS = /<(\/?)(script|style|svg|noscript|nav|footer|header|article|a|button|summary|h[1-6]|title|loc|item|source)\b|(<!--)|(-->)/gi;

function rereadWork(html: string) {
  const marks = [...html.matchAll(PAIRS)];
  const closes = new Map<string, number>();
  let work = 0;
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    const [, slash, tag, comment] = marks[index];
    const at = marks[index].index;
    const name = tag?.toLowerCase() || "comment";
    if (tag ? !slash : comment) work += (closes.get(name) ?? html.length) - at;
    else closes.set(name, at);
  }
  return work;
}

/** The same page, with each tag closed after 5,000 characters at the latest. Throws when the page is too broken to read. */
export function readablePage(source: string) {
  const html = source.replace(/\s{100,}/g, (run) => (run.includes("\n") ? "\n" : " "));
  let work = rereadWork(html);
  if (work > WORK_LIMIT) throw new Error("public_page_not_readable");
  const parts: string[] = [];
  let from = 0;
  let close = -1;
  for (let at = html.indexOf("<"); at >= 0; at = html.indexOf("<", at + 1)) {
    if (at < from) continue;
    if (close < at) close = html.indexOf(">", at);
    if (close < 0) close = html.length;
    const inScript = /^<script\b/i.test(html.slice(at, at + 8));
    if (close - at > LONGEST_TAG) {
      parts.push(html.slice(from, at + LONGEST_TAG), ">");
      from = at + LONGEST_TAG;
    }
    work += Math.min(close - at, LONGEST_TAG);
    if (work > WORK_LIMIT) throw new Error("public_page_not_readable");
    // Program code and job data in a script stay as they are.
    if (inScript && close < html.length) {
      const end = html.slice(close, close + 5_000_000).search(/<\/script/i);
      if (end > 0) at = close + end - 1;
    }
  }
  return parts.length ? parts.join("") + html.slice(from) : html;
}
