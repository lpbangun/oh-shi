/**
 * OH SHI board list: one row per public company job board, with the sources
 * that named it, when we last asked the board, and what it answered. The list
 * is a file (not D1), so checking 16,000 boards costs no database writes.
 * These are the pure rules; scripts/sources/board-list.ts does the reading.
 */
import type { NormalizedJob } from "./ats-adapters";
import { extraCareersUrl } from "./ats-extra";
import { websiteFromJobLinks } from "./board-website";

export const BOARD_LIST_PROVIDERS = ["ashby", "greenhouse", "lever", "gem", "rippling"] as const;
export type BoardListProvider = (typeof BOARD_LIST_PROVIDERS)[number];

/**
 * hiring: the board has at least one US or Canada job. abroad: it has jobs, but
 * none in the US or Canada. empty: it has no jobs. gone: the provider says that
 * the board does not exist. unchecked: we have no clear answer yet (never
 * asked, or the request failed).
 */
export type BoardStatus = "hiring" | "abroad" | "empty" | "gone" | "unchecked";

export type BoardRow = {
  provider: BoardListProvider;
  board: string;
  name: string;
  sources: string[];
  status: BoardStatus;
  usCaJobs: number;
  /** US/Canada jobs that the employer first published in the 7 days before the check. */
  usCaNew7d: number;
  newestPosted: string;
  firstSeen: string;
  lastChecked: string;
  /** Last day the status changed between two clear answers. Empty until we see a change. */
  statusChanged: string;
  /** The company's own domain. Empty when we do not know it. */
  website: string;
  /** Where the website comes from. "job_text_exact": the job text links to a site with exactly the company's name. "job_text": the name fits only in part. "none": we read the job text and found no site. */
  websiteFrom: "" | "job_links" | "list" | "job_text_exact" | "job_text" | "none";
};

export type BoardAnswer =
  | { status: "hiring" | "abroad" | "empty"; usCaJobs: number; usCaNew7d: number; newestPosted: string; name?: string; website?: string }
  | { status: "gone" }
  | { status: "failed" };

export type BoardChange = { date: string; provider: BoardListProvider; board: string; name: string; change: "added" | "started_hiring" | "stopped_hiring" | "gone"; usCaJobs: number };

export function boardListKey(provider: string, board: string) {
  return `${provider}:${board.trim().toLowerCase()}`;
}

/** Page names under the board hosts that are not company boards. */
const NOT_BOARD = /^(?:api|embed|v\d+|static|assets|favicon\.ico|robots\.txt|sitemap\.xml|_next|jobs|login|apply)$/i;

export function isBoardListProvider(value: string): value is BoardListProvider {
  return (BOARD_LIST_PROVIDERS as readonly string[]).includes(value);
}

/** Adds the boards that one source names. Keeps what we already know about each board. */
export function mergeSource(
  rows: Map<string, BoardRow>,
  source: string,
  entries: Iterable<{ provider: string; board: string; name?: string; website?: string }>,
  today: string,
) {
  const added: BoardRow[] = [];
  for (const entry of entries) {
    const board = entry.board.trim();
    if (!isBoardListProvider(entry.provider) || !board || board.length > 100 || NOT_BOARD.test(board)) continue;
    const key = boardListKey(entry.provider, board);
    const known = rows.get(key);
    if (known) {
      if (!known.sources.includes(source)) known.sources = [...known.sources, source].sort();
      if (!known.name && entry.name) known.name = entry.name.trim();
      if (entry.website && known.websiteFrom !== "job_links" && known.websiteFrom !== "list") Object.assign(known, { website: entry.website, websiteFrom: "list" });
      continue;
    }
    const row: BoardRow = {
      provider: entry.provider, board, name: entry.name?.trim() || "", sources: [source], status: "unchecked",
      usCaJobs: 0, usCaNew7d: 0, newestPosted: "", firstSeen: today, lastChecked: "", statusChanged: "",
      website: entry.website || "", websiteFrom: entry.website ? "list" : "",
    };
    rows.set(key, row);
    added.push(row);
  }
  return added;
}

/** jobs: what the board readers of lib/ats-adapters.ts return, so US and Canada jobs only. total: all jobs on the board. */
export function summarizeJobs(jobs: NormalizedJob[], total: number, now: Date): BoardAnswer {
  if (!jobs.length) return { status: total > 0 ? "abroad" : "empty", usCaJobs: 0, usCaNew7d: 0, newestPosted: "" };
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const times = jobs.map((job) => Date.parse(job.publishedAt || "")).filter((time) => Number.isFinite(time) && time <= now.getTime());
  const website = websiteFromJobLinks(jobs.map((job) => job.canonicalUrl));
  return {
    status: "hiring",
    ...(website ? { website } : {}),
    usCaJobs: jobs.length,
    usCaNew7d: times.filter((time) => time >= weekAgo).length,
    newestPosted: times.length ? new Date(times.reduce((a, b) => Math.max(a, b))).toISOString().slice(0, 10) : "",
  };
}

/** Puts one answer on its row. A failed request changes nothing, so an outage never looks like a closed board. */
export function applyAnswer(row: BoardRow, answer: BoardAnswer, today: string): BoardChange | null {
  if (answer.status === "failed") return null;
  const before = row.status;
  row.status = answer.status;
  row.lastChecked = today;
  if (answer.status === "gone") Object.assign(row, { usCaJobs: 0, usCaNew7d: 0 });
  else {
    row.usCaJobs = answer.usCaJobs;
    row.usCaNew7d = answer.usCaNew7d;
    if (answer.newestPosted) row.newestPosted = answer.newestPosted;
    if (answer.name && !row.name) row.name = answer.name;
    if (answer.website) Object.assign(row, { website: answer.website, websiteFrom: "job_links" });
  }
  if (before === "unchecked" || before === row.status) return null;
  row.statusChanged = today;
  if (before !== "hiring" && (row.status === "abroad" || row.status === "empty")) return null;
  const change = row.status === "hiring" ? "started_hiring" : row.status === "gone" ? "gone" : "stopped_hiring";
  return { date: today, provider: row.provider, board: row.board, name: row.name, change, usCaJobs: row.usCaJobs };
}

/** Days until the next check: boards with US/Canada jobs daily, the rest weekly, missing boards monthly. */
export function checkEveryDays(row: BoardRow) {
  if (row.status === "unchecked") return 0;
  if (row.status === "gone") return 30;
  return row.status === "hiring" ? 1 : 7;
}

export function isDue(row: BoardRow, today: string) {
  if (!row.lastChecked) return true;
  return (Date.parse(today) - Date.parse(row.lastChecked)) / 86_400_000 >= checkEveryDays(row);
}

const COLUMNS = ["provider", "board", "name", "sources", "status", "us_ca_jobs", "us_ca_new_7d", "newest_posted", "first_seen", "last_checked", "status_changed", "website", "website_from", "board_url"] as const;

export function boardUrl(provider: BoardListProvider, board: string) {
  const id = encodeURIComponent(board);
  if (provider === "ashby") return `https://jobs.ashbyhq.com/${id}`;
  if (provider === "gem" || provider === "rippling") return extraCareersUrl(provider, board);
  return provider === "lever" ? `https://jobs.lever.co/${id}` : `https://job-boards.greenhouse.io/${id}`;
}

export function csvCell(value: string | number) {
  const plain = String(value).replace(/[\r\n]+/g, " ");
  return /[",]/.test(plain) ? `"${plain.replace(/"/g, '""')}"` : plain;
}

export function toCsv(rows: Iterable<BoardRow>) {
  const sorted = [...rows].sort((a, b) => a.provider.localeCompare(b.provider) || (boardListKey(a.provider, a.board) < boardListKey(b.provider, b.board) ? -1 : 1));
  const lines = sorted.map((row) => [
    row.provider, row.board, row.name, row.sources.join(" "), row.status, row.usCaJobs, row.usCaNew7d,
    row.newestPosted, row.firstSeen, row.lastChecked, row.statusChanged, row.website, row.websiteFrom, boardUrl(row.provider, row.board),
  ].map(csvCell).join(","));
  return `${COLUMNS.join(",")}\n${lines.join("\n")}\n`;
}

/** Small CSV reader (quoted cells, no line breaks inside a cell). First line is the header. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const read = (line: string) => {
    const cells: string[] = [];
    let value = "";
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (quoted) {
        if (char !== '"') value += char;
        else if (line[index + 1] === '"') { value += '"'; index += 1; } else quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === ",") { cells.push(value); value = ""; } else value += char;
    }
    return [...cells, value];
  };
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  const header = read(lines[0] || "");
  return lines.slice(1).map((line) => {
    const cells = read(line);
    return Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ""]));
  });
}

export function fromCsv(text: string) {
  const rows = new Map<string, BoardRow>();
  for (const item of parseCsv(text)) {
    if (!isBoardListProvider(item.provider)) continue;
    rows.set(boardListKey(item.provider, item.board), {
      provider: item.provider, board: item.board, name: item.name, sources: item.sources.split(" ").filter(Boolean),
      status: item.status as BoardStatus, usCaJobs: Number(item.us_ca_jobs) || 0,
      usCaNew7d: Number(item.us_ca_new_7d) || 0, newestPosted: item.newest_posted, firstSeen: item.first_seen,
      lastChecked: item.last_checked, statusChanged: item.status_changed,
      website: item.website || "", websiteFrom: (item.website_from || "") as BoardRow["websiteFrom"],
    });
  }
  return rows;
}
