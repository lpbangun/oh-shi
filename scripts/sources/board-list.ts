/**
 * Builds and re-checks the OH SHI board list (data rules: lib/board-list.ts).
 * It reads open lists of company job boards that other people publish, the
 * Common Crawl list from commoncrawl-boards.ts and our own live boards, then
 * asks each board itself through the public JSON feed of its provider. Only
 * board names come from the lists; every count is from our own check.
 *
 * Usage:
 *   npx tsx scripts/sources/board-list.ts <folder> [--lists <folder>] [--commoncrawl <file>] [--live <url>] [--old-links <file>] [--startups <file>] [--limit N] [--guess-limit N] [--website-limit N] [--jobs-out <file>]
 * <folder> holds boards.csv (created when missing), changes.csv, guesses.csv,
 * boards.json and summary.json. --lists holds one clone per entry of LISTS, by
 * its id. --old-links is data/old-job-links.jsonl.gz (boards of the first OH SHI
 * site). --startups is the Y Combinator directory file (companies/all.json of
 * https://github.com/yc-oss/api). For each startup in it, and for each recent
 * raise on the live site, that no list has a board for, the script asks Ashby
 * and Greenhouse if a board with the startup's name exists.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { normalizeProvider, type NormalizedJob } from "../../lib/ats-adapters";
import { extraEndpoint, parseExtraBoard } from "../../lib/ats-extra";
import { ownTextSaysSelfFunded, textProof } from "../../lib/startup-proof";
import { roleMix } from "../../lib/board-index";
import { isEarlyCareer, jobPrint, morningBoards, newJobs, readSeenJobs, startupRole, writeSeenJobs, type NewJobRow } from "../../lib/morning-jobs";
import { aliasSlugCandidates, slugCandidates } from "../../lib/ats-slug-probe";
import {
  applyAnswer, BOARD_LIST_PROVIDERS, boardListKey, csvCell, fromCsv, isDue, mergeSource, parseCsv, summarizeJobs, toCsv,
  type BoardAnswer, type BoardChange, type BoardListProvider, type BoardRow,
} from "../../lib/board-list";
import { companyDomain, isExactWebsite, websiteFromJobText } from "../../lib/board-website";

/** Lists whose licence lets anyone reuse and republish the board names, with credit. */
const LISTS: Array<{ id: string; files: string[]; provider?: string; board: string; name?: string; website?: string }> = [
  // https://github.com/storesignalhq/ats-job-boards, CC BY 4.0
  { id: "storesignal", files: ["boards.csv"], provider: "ats", board: "slug", name: "company_name" },
  // https://github.com/veresk06/open-ats-feed, data in the public domain
  { id: "open-ats-feed", files: ["docs/data/all.csv"], provider: "provider", board: "token" },
  // https://github.com/kalil0321/ats-scrapers, MIT
  { id: "stapply", files: BOARD_LIST_PROVIDERS.map((provider) => `ats-companies/${provider}.csv`), board: "slug", name: "name" },
  // https://github.com/mrvishal2k2/ats-job-hunter, Apache 2.0
  { id: "ats-job-hunter", files: BOARD_LIST_PROVIDERS.map((provider) => `ats/${provider}.csv`), board: "slug", name: "company_name", website: "domain" },
];

const USER_AGENT = "OH-SHI-discovery/1.0";
/** Milliseconds between two requests to one host. Lever's robots.txt asks for one a second. */
const GAP_MS: Record<BoardListProvider, number> = { ashby: 350, greenhouse: 250, lever: 1_050, gem: 600, rippling: 600 };
const ENDPOINT: Record<BoardListProvider, (id: string) => string> = {
  ashby: (id) => `https://api.ashbyhq.com/posting-api/job-board/${id}`,
  // Without content=true: no descriptions, so the answer is about 50 times smaller.
  greenhouse: (id) => `https://boards-api.greenhouse.io/v1/boards/${id}/jobs`,
  lever: (id) => `https://api.lever.co/v0/postings/${id}?mode=json`,
  gem: (id) => extraEndpoint("gem", decodeURIComponent(id)),
  rippling: (id) => extraEndpoint("rippling", decodeURIComponent(id)),
};

const args = process.argv.slice(2);
const option = (name: string) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const folder = args[0];
if (!folder || folder.startsWith("--")) throw new Error("Pass the folder of the board list.");
const limit = Number(option("--limit")) || Infinity;
const jobsOut = option("--jobs-out");
const now = new Date();
const today = now.toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

await mkdir(folder, { recursive: true });
const listFile = join(folder, "boards.csv");
const previous = await readFile(listFile, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
const rows = fromCsv(previous);
const firstRun = rows.size === 0;
const changes: BoardChange[] = [];
// The morning check: the jobs that each board did not have at its last check.
const seenFile = join(folder, "seen-jobs.txt");
const seen = readSeenJobs(await readFile(seenFile, "utf8").catch(() => ""));
const onSite = new Set<string>();
const newRows: NewJobRow[] = [];
const newTotals = { allNewJobs: 0, startupRoles: 0 };

function merge(source: string, entries: Array<{ provider: string; board: string; name?: string; website?: string }>) {
  const added = mergeSource(rows, source, entries, today);
  console.log(`${source}: ${entries.length} entries, ${added.length} new boards.`);
  // The first run is the baseline; it does not mean that 16,000 boards opened today.
  if (!firstRun) changes.push(...added.map((row) => ({ date: today, provider: row.provider, board: row.board, name: row.name, change: "added" as const, usCaJobs: 0 })));
}

const decode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
const live = option("--live");
if (live) {
  // This endpoint returns every board in one answer.
  const response = await fetch(new URL("/api/v1/boards", live), { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Live boards: HTTP ${response.status}`);
  const { data } = await response.json() as { data: { boards: Array<{ provider: string; boardId: string }> } };
  for (const board of data.boards) onSite.add(boardListKey(board.provider, board.boardId));
  merge("ohshi", data.boards.map((board) => ({ provider: board.provider, board: board.boardId })));
}
const oldLinks = option("--old-links");
if (oldLinks) {
  const ids = new Set(gunzipSync(await readFile(oldLinks)).toString("utf8").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { source_id: string }).source_id));
  merge("ohshi", [...ids].map((id) => ({ provider: id.split(":")[0], board: decode(id.split(":").slice(1).join(":")) })));
}
const lists = option("--lists");
if (lists) {
  for (const list of LISTS) {
    const entries = [];
    for (const file of list.files) {
      const provider = file.split("/").pop()?.replace(/\.csv$/, "") || "";
      for (const row of parseCsv(await readFile(join(lists, list.id, file), "utf8"))) {
        entries.push({ provider: list.provider ? row[list.provider] : provider, board: decode(row[list.board] || ""), name: list.name ? row[list.name] : "", website: list.website ? companyDomain(row[list.website] || "") : "" });
      }
    }
    merge(list.id, entries);
  }
}
const commonCrawl = option("--commoncrawl");
if (commonCrawl) {
  const { boards } = JSON.parse(await readFile(commonCrawl, "utf8")) as { boards: string[] };
  merge("commoncrawl", boards.map((key) => ({ provider: key.split(":")[0], board: key.split(":").slice(1).join(":") })));
}

async function ask(row: BoardRow): Promise<{ answer: BoardAnswer; jobs: NormalizedJob[] }> {
  const failed = { answer: { status: "failed" } as BoardAnswer, jobs: [] };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(ENDPOINT[row.provider](encodeURIComponent(row.board)), {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 404) { await response.body?.cancel(); return { answer: { status: "gone" }, jobs: [] }; }
      if (response.ok) {
        const payload = await response.json() as unknown[] | { jobs?: unknown[] };
        const extra = row.provider === "gem" || row.provider === "rippling";
        const all = extra ? parseExtraBoard(row.provider as "gem" | "rippling", row.board, payload) : Array.isArray(payload) ? payload : payload.jobs;
        if (!Array.isArray(all)) return failed;
        const jobs = normalizeProvider(row.provider, payload, row.board);
        return { answer: summarizeJobs(jobs, all.length, now), jobs };
      }
      await response.body?.cancel();
      if (response.status !== 429 && response.status < 500) return failed;
    } catch { /* network error or bad JSON: try again */ }
    await sleep(5_000 * 3 ** attempt);
  }
  return failed;
}

type Startup = { name: string; domain: string };
const host = (value: string) => { try { return new URL(/^https?:/i.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** Recent raises first, then Y Combinator companies from the newest. */
async function startupsToGuess() {
  const startups: Startup[] = [];
  if (live) {
    for (let offset: number | null = 0; offset !== null;) {
      const response: Response = await fetch(new URL(`/api/v1/raises?limit=100&offset=${offset}`, live), { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) { console.log(`Raises: HTTP ${response.status}; the raises read so far are used.`); break; }
      const { data } = await response.json() as { data: { raises: Array<{ company_name: string; company_domain: string | null }>; next_offset: number | null } };
      startups.push(...data.raises.map((raise) => ({ name: raise.company_name, domain: host(raise.company_domain || "") })));
      offset = data.raises.length ? data.next_offset : null;
    }
  }
  const file = option("--startups");
  if (file) {
    const companies = JSON.parse(await readFile(file, "utf8")) as Array<{ name: string; website?: string; status: string; launched_at?: number }>;
    startups.push(...companies.filter((company) => company.status === "Active")
      .sort((a, b) => (b.launched_at || 0) - (a.launched_at || 0))
      .map((company) => ({ name: company.name, domain: host(company.website || "") })));
  }
  return startups;
}

/** Board names a startup would pick. The first word alone is left out: it finds other companies. */
function guessNames({ name, domain }: Startup) {
  const firstWord = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0];
  const words = name.trim().split(/\s+/).length;
  const base = domain || `${name.toLowerCase().replace(/[^a-z0-9]+/g, "")}.com`;
  return [...new Set([...slugCandidates(base), ...aliasSlugCandidates(base, name)])].filter((slug) => words === 1 || slug !== firstWord || base.startsWith(`${slug}.`));
}

/** new-jobs.csv holds the last 3 days. A second run on the same day adds to it. */
async function saveNewJobs() {
  newTotals.startupRoles = newRows.length;
  const file = join(folder, "new-jobs.csv");
  const oldest = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const kept = parseCsv(await readFile(file, "utf8").catch(() => "")).filter((row) => row.found >= oldest);
  const header = ["found", "provider", "board", "company", "title", "role", "early_career", "location", "posted", "on_site", "url"];
  const rowsNow = newRows.map((row) => [row.found, row.provider, row.board, row.company, row.title, row.role, row.early ? "yes" : "no", row.location, row.posted, row.onSite ? "yes" : "no", row.url]);
  const lines = [...rowsNow, ...kept.map((row) => header.map((name) => row[name] ?? ""))].map((cells) => cells.map(csvCell).join(","));
  await writeFile(file, `${header.join(",")}\n${lines.join("\n")}\n`);
  // The import takes these boards first. A run that found nothing keeps the list of the run before.
  const boards = morningBoards(newRows);
  if (boards.length) await writeFile(join(folder, "morning-boards.txt"), `${boards.join("\n")}\n`);
  console.log(`New jobs: ${newTotals.allNewJobs}; startup roles: ${newRows.length}; boards not on the site yet: ${boards.length}.`);
}

async function save() {
  await writeFile(listFile, toCsv(rows.values()));
}

// Companies that write that they are self-funded (bootstrapped). Greenhouse and
// Rippling give no job text in their lists, so data/board-index/self-funded.txt holds those.
const selfFunded = new Set<string>();
function noteSelfFunded(row: BoardRow, jobs: NormalizedJob[]) {
  if (ownTextSaysSelfFunded(textProof(jobs.map((job) => job.description || "")), roleMix(jobs.map((job) => job.title)).startup)) selfFunded.add(`${row.provider}:${row.board}`);
}

function noteNewJobs(row: BoardRow, jobs: NormalizedJob[]) {
  const key = boardListKey(row.provider, row.board);
  const fresh = newJobs(jobs, seen.get(key), now);
  if (jobs.length) seen.set(key, new Set(jobs.map((job) => jobPrint(job.externalId))));
  else seen.delete(key);
  newTotals.allNewJobs += fresh.length;
  for (const job of fresh) {
    const role = startupRole(job.title);
    if (!role) continue;
    newRows.push({
      found: today, provider: row.provider, board: row.board, company: row.name || row.board, title: job.title, role, early: isEarlyCareer(job.title),
      location: job.location, posted: (job.publishedAt || "").slice(0, 10), onSite: onSite.has(key), url: job.canonicalUrl,
    });
  }
}

const totals = { checked: 0, failed: 0 };
async function checkProvider(provider: BoardListProvider) {
  const due = [...rows.values()].filter((row) => row.provider === provider && isDue(row, today)).slice(0, limit);
  console.log(`${provider}: ${due.length} boards to check.`);
  const pending = new Set<Promise<void>>();
  let failuresInARow = 0;
  for (const [index, row] of due.entries()) {
    // Requests start at a fixed pace; at most 4 wait for an answer at one time.
    if (pending.size >= 4) await Promise.race(pending);
    if (failuresInARow >= 25) { console.log(`${provider}: stopped after 25 failures in a row; the rest stays as it was.`); break; }
    const job = ask(row).then(async ({ answer, jobs }) => {
      totals.checked += 1;
      if (answer.status === "failed") { totals.failed += 1; failuresInARow += 1; } else failuresInARow = 0;
      const change = applyAnswer(row, answer, today);
      if (change) changes.push(change);
      if (answer.status !== "failed") { noteNewJobs(row, jobs); noteSelfFunded(row, jobs); }
      if (jobsOut) {
        const lines = jobs.map((item) => JSON.stringify({
          board: boardListKey(provider, row.board), name: row.name, title: item.title, family: item.roleFamily, location: item.location,
          remote: item.remoteStatus, posted: item.publishedAt, url: item.canonicalUrl,
        }));
        if (lines.length) await appendFile(jobsOut, `${lines.join("\n")}\n`);
      }
    }).finally(() => pending.delete(job));
    pending.add(job);
    if (index % 500 === 499) { console.log(`${provider}: ${index + 1} of ${due.length}`); await save(); }
    await sleep(GAP_MS[provider]);
  }
  await Promise.all(pending);
}
await save();
await Promise.all(BOARD_LIST_PROVIDERS.map(checkProvider));
await save();
await writeFile(seenFile, writeSeenJobs(seen));
await saveNewJobs();
if (selfFunded.size) await writeFile(join(folder, "self-funded.txt"), `${[...selfFunded].sort().join("\n")}\n`);

// Ashby has the website on its own board page. For the others, read the job text
// once.
const websiteLimit = Number(option("--website-limit") ?? 500);
async function readJson(url: string) {
  const response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!response?.ok) { await response?.body?.cancel(); return null; }
  return response.json().catch(() => null) as Promise<unknown>;
}
async function findWebsite(row: BoardRow) {
  const id = encodeURIComponent(row.board);
  let name = row.name;
  let texts: string[];
  if (row.provider === "lever") {
    const jobs = await readJson(`${ENDPOINT.lever(id)}&limit=5`) as Array<{ description?: string; additional?: string }> | null;
    if (!Array.isArray(jobs)) return;
    texts = jobs.map((job) => `${job.description || ""} ${job.additional || ""}`);
  } else if (row.provider === "gem") {
    const jobs = parseExtraBoard("gem", row.board, await readJson(ENDPOINT.gem(id)));
    if (!jobs) return;
    texts = jobs.slice(0, 15).map((job) => job.description);
  } else if (row.provider === "rippling") {
    // The list has no job text, so read one job.
    const jobs = parseExtraBoard("rippling", row.board, await readJson(ENDPOINT.rippling(id)));
    if (!jobs?.length) return;
    const job = await readJson(`${ENDPOINT.rippling(id)}/${encodeURIComponent(jobs[0].externalId)}`) as { description?: { company?: string; role?: string } | string } | null;
    if (!job) return;
    texts = [typeof job.description === "string" ? job.description : `${job.description?.company || ""} ${job.description?.role || ""}`];
  } else {
    const board = await readJson(`https://boards-api.greenhouse.io/v1/boards/${id}`) as { name?: string; content?: string } | null;
    const all = await readJson(`${ENDPOINT.greenhouse(id)}?content=true`) as { jobs?: Array<{ content?: string }> } | null;
    if (!board || !Array.isArray(all?.jobs)) return;
    name = board.name || name;
    texts = [board.content || "", ...all.jobs.slice(0, 15).map((job) => job.content || "")];
  }
  const website = websiteFromJobText(texts, [row.board, name]);
  Object.assign(row, { website, websiteFrom: !website ? "none" : isExactWebsite(website, [row.board, name]) ? "job_text_exact" : "job_text" });
}
let websitesAsked = 0;
await Promise.all((["greenhouse", "lever", "gem", "rippling"] as const).map(async (provider) => {
  const open = [...rows.values()].filter((row) => row.provider === provider && row.status === "hiring" && !row.websiteFrom).slice(0, websiteLimit);
  const pending = new Set<Promise<void>>();
  for (const [index, row] of open.entries()) {
    if (pending.size >= 4) await Promise.race(pending);
    const job = findWebsite(row).finally(() => pending.delete(job));
    pending.add(job);
    websitesAsked += 1;
    if (index % 250 === 249) { console.log(`${provider} websites: ${index + 1} of ${open.length}`); await save(); }
    await sleep(provider === "lever" ? GAP_MS.lever : 2 * GAP_MS[provider]);
  }
  await Promise.all(pending);
}));
await save();

// Startups that no list has a board for: ask the two providers that startups use
// most. A name that has no board is asked again after 30 days.
const guessFile = join(folder, "guesses.csv");
const tried = new Map(parseCsv(await readFile(guessFile, "utf8").catch(() => "name,last_tried\n")).map((row) => [row.name, row.last_tried]));
const guesses = new Set<string>();
let startupsWithoutBoard = 0;
for (const startup of await startupsToGuess()) {
  const names = guessNames(startup);
  if (names.some((name) => BOARD_LIST_PROVIDERS.some((provider) => rows.has(boardListKey(provider, name))))) continue;
  startupsWithoutBoard += 1;
  for (const name of names) if (!tried.has(name) || Date.parse(today) - Date.parse(tried.get(name) as string) >= 30 * 86_400_000) guesses.add(name);
}
const guessList = [...guesses].slice(0, Number(option("--guess-limit") ?? 3_000));
console.log(`${startupsWithoutBoard} startups have no board in the list; ${guesses.size} names to ask, ${guessList.length} in this run.`);
let guessed = 0;
const answered = new Map<string, number>();
await Promise.all((["ashby", "greenhouse"] as const).map(async (provider) => {
  const pending = new Set<Promise<void>>();
  let failuresInARow = 0;
  for (const name of guessList) {
    if (pending.size >= 4) await Promise.race(pending);
    if (failuresInARow >= 25) { console.log(`${provider}: names stopped after 25 failures in a row.`); break; }
    const [row] = mergeSource(new Map(), "ohshi-guess", [{ provider, board: name }], today);
    if (!row) continue;
    const job = ask(row).then(({ answer }) => {
      if (answer.status === "failed") { failuresInARow += 1; return; }
      failuresInARow = 0;
      answered.set(name, (answered.get(name) || 0) + 1);
      if (answer.status === "gone") return;
      applyAnswer(row, answer, today);
      rows.set(boardListKey(provider, name), row);
      guessed += 1;
      if (!firstRun) changes.push({ date: today, provider, board: name, name: "", change: "added", usCaJobs: row.usCaJobs });
    }).finally(() => pending.delete(job));
    pending.add(job);
    await sleep(GAP_MS[provider]);
  }
  await Promise.all(pending);
}));
// Only a name that both providers answered counts as tried.
for (const [name, count] of answered) if (count === 2) tried.set(name, today);
await writeFile(guessFile, `name,last_tried\n${[...tried].sort(([a], [b]) => (a < b ? -1 : 1)).map((row) => row.join(",")).join("\n")}\n`);
console.log(`${guessed} boards found that no list has.`);
await save();

if (changes.length) {
  const changesFile = join(folder, "changes.csv");
  const exists = await readFile(changesFile, "utf8").then(() => true, () => false);
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  await appendFile(changesFile, `${exists ? "" : "date,change,provider,board,name,us_ca_jobs\n"}${changes.map((item) => [item.date, item.change, item.provider, quote(item.board), quote(item.name), item.usCaJobs].join(",")).join("\n")}\n`);
}
const all = [...rows.values()];
const useful = all.filter((row) => row.status === "hiring");
// The shape that import-board-index.ts reads: only boards with US or Canada jobs.
await writeFile(join(folder, "boards.json"), `${JSON.stringify({ boards: useful.map((row) => boardListKey(row.provider, row.board)).sort() }, null, 1)}\n`);
const summary = {
  updated: now.toISOString(),
  boards: all.length,
  byProvider: Object.fromEntries(BOARD_LIST_PROVIDERS.map((provider) => {
    const mine = all.filter((row) => row.provider === provider);
    const count = (status: string) => mine.filter((row) => row.status === status).length;
    return [provider, { boards: mine.length, hiring: count("hiring"), abroad: count("abroad"), empty: count("empty"), gone: count("gone"), unchecked: count("unchecked"), usCaJobs: mine.reduce((sum, row) => sum + row.usCaJobs, 0), usCaNew7d: mine.reduce((sum, row) => sum + row.usCaNew7d, 0) }];
  })),
  usefulBoards: useful.length,
  usCaJobs: useful.reduce((sum, row) => sum + row.usCaJobs, 0),
  usCaNew7d: useful.reduce((sum, row) => sum + row.usCaNew7d, 0),
  thisRun: { ...totals, namesAsked: guessList.length, foundByName: guessed, changes: changes.length, websitesAsked, ...newTotals },
  websites: useful.filter((row) => row.website).length,
};
await writeFile(join(folder, "summary.json"), `${JSON.stringify(summary, null, 1)}\n`);
console.log(JSON.stringify(summary, null, 1));
