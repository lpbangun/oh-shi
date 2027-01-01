/**
 * Job-board index import: boards listed by the Common Crawl URL index
 * (commoncrawl-boards.json from scripts/sources/commoncrawl-boards.ts).
 * For each board: fetch it (public JSON), count US/Canada jobs, find the
 * company website (Ashby gives it; for Greenhouse the homepage must name the
 * company), sort it with lib/board-index.ts, and keep only startups. The real
 * import sends registry evidence only; discovery then live-checks each board.
 *
 * Usage:
 *   npx tsx scripts/sources/import-board-index.ts <commoncrawl-boards.json> --dry-run [--limit N] [--random]
 *   OH_SHI_BASE_URL=... OH_SHI_INGEST_TOKEN=... npx tsx ... <file> --import [--limit N]
 * --decent: a company without a known raise must also pass the decent-company check (paid, small).
 * --decent-list N: with --dry-run, print the first N new companies that the check lets in, then stop.
 * --limit stages the import (for example 300 boards first).
 */
import { readFile, writeFile } from "node:fs/promises";
import { ownJob } from "../own-job.mjs";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { ashbyOrganization, greenhouseBoardName } from "../../lib/ats-slug-probe";
import { boardCompanyName, wikidataCompanyFacts, boardIndexEvidence, classifyBoard, isListedName, listedNameSet, roleMix, sizeLimitsFromEnv, type BoardClass, type RoleMix } from "../../lib/board-index";
const sizeLimits = sizeLimitsFromEnv(process.env);
import { registrableDomain } from "../../lib/domain-registry";
import { isNorthAmericaEligible } from "../../lib/job-normalization";
import { pacedFetcher, resolveRaiseDomain } from "../../lib/radar/domain-resolve";
import { productProof, type ProductProof } from "../../lib/own-product";
import { textProof, type TextProof } from "../../lib/startup-proof";
import { extraCareersUrl, isExtraAtsProvider } from "../../lib/ats-extra";
import type { AtsProvider } from "../../lib/source-registry";
import { decentWithProof } from "../../lib/decent-company";
import { DECENT_USD_PER_DAY, openDecentJudge } from "./decent-judge";

const USER_AGENT = "OH-SHI-discovery/1.0 (https://ohshi.work/how-it-works)";
const args = process.argv.slice(2);
const file = args[0];
if (!file) throw new Error("Pass commoncrawl-boards.json.");
const mode = args.includes("--import") ? "import" : "dry-run";
// --max-overdue-boards N: board checks come first. When more than N tracked
// boards are late (GET /api/v1/boards "overdue"), new boards would only make
// every board later, so stop before any work.
const maxOverdueIndex = args.indexOf("--max-overdue-boards");
if (maxOverdueIndex >= 0) {
  const limit = Number(args[maxOverdueIndex + 1]);
  const site = (process.env.OH_SHI_BASE_URL || "https://ohshi.lpbangun.workers.dev").replace(/\/$/, "");
  const boards = await (await fetch(`${site}/api/v1/boards?limit=1`, { headers: ownJob(), signal: AbortSignal.timeout(60_000) })).json() as { data?: { overdue?: number } };
  const overdue = Number(boards.data?.overdue);
  if (!Number.isFinite(overdue) || !Number.isFinite(limit)) throw new Error("Cannot read late boards for --max-overdue-boards.");
  if (overdue > limit) {
    console.log(`Skipped: ${overdue} tracked boards are late (limit ${limit}). The board checks must catch up first.`);
    process.exit(0);
  }
  console.log(`Late boards ${overdue}, limit ${limit}: go on.`);
}
const limitIndex = args.indexOf("--limit");
const limit = limitIndex >= 0 ? Number(args[limitIndex + 1]) : Infinity;
const random = args.includes("--random");

/**
 * With a .csv board list (data/board-index/boards.csv), --recent keeps only the
 * boards with a US or Canada job posted in the last 7 days, newest first.
 * Those are the most useful to a job seeker.
 */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted && char === '"' && line[index + 1] === '"') { cell += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { cells.push(cell); cell = ""; }
    else cell += char;
  }
  cells.push(cell);
  return cells;
}

/** Website per board from boards.csv ("website", "website_from"), by provider:board. */
const listedWebsites = new Map<string, { website: string; from: string }>();
/** Company name per board from boards.csv: Lever, Gem and Rippling do not give one in their feed. */
const listedNames = new Map<string, string>();

async function boardKeys(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8");
  if (!path.endsWith(".csv")) return (JSON.parse(text) as { boards: string[] }).boards;
  const [header, ...lines] = text.trim().split("\n");
  const columns = header.split(",");
  const at = (name: string) => columns.indexOf(name);
  const rows = lines.map(splitCsvLine).filter((cells) => Number(cells[at("us_ca_jobs")]) > 0);
  for (const cells of rows) {
    if (cells[at("name")]) listedNames.set(`${cells[at("provider")]}:${cells[at("board")]}`.toLowerCase(), cells[at("name")]);
    const website = at("website") >= 0 ? cells[at("website")] : "";
    if (website && website !== "none") listedWebsites.set(`${cells[at("provider")]}:${cells[at("board")]}`.toLowerCase(), { website, from: cells[at("website_from")] || "" });
  }
  const kept = args.includes("--recent") ? rows.filter((cells) => Number(cells[at("us_ca_new_7d")]) > 0) : rows;
  // --by-jobs: most US/Canada jobs first, so each daily batch adds the most
  // jobs for job seekers (the recall test, 25 Dec 2026, missed big boards).
  if (args.includes("--by-jobs")) kept.sort((a, b) => Number(b[at("us_ca_jobs")]) - Number(a[at("us_ca_jobs")]));
  else kept.sort((a, b) => (b[at("newest_posted")] || "").localeCompare(a[at("newest_posted")] || ""));
  return kept.map((cells) => `${cells[at("provider")]}:${cells[at("board")]}`);
}

const keysFileIndex = args.indexOf("--keys");
// --keys <file>: one provider:board per line (to measure the same boards again).
// boardKeys also loads the board list's websites, which --keys needs too.
const listKeys = await boardKeys(file);
const keys = keysFileIndex >= 0
  ? (await readFile(args[keysFileIndex + 1], "utf8")).split("\n").map((line) => line.trim()).filter(Boolean)
  : listKeys;
// --skip <file>: boards imported before (one provider:board per line).
// --skip-tracked: also skip boards the live site already tracks.
const skipIndex = args.indexOf("--skip");
const skipped = new Set<string>();
const tracked = new Set<string>();
if (skipIndex >= 0) {
  try {
    for (const line of (await readFile(args[skipIndex + 1], "utf8")).split("\n")) if (line.trim()) skipped.add(line.trim().toLowerCase());
  } catch { /* no file yet */ }
}
if (args.includes("--skip-tracked")) {
  const site = (process.env.OH_SHI_BASE_URL || "https://ohshi.lpbangun.workers.dev").replace(/\/$/, "");
  const response = await fetch(`${site}/api/v1/boards`, { headers: ownJob(), signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Tracked boards: HTTP ${response.status}`);
  for (const item of ((await response.json()) as { data: { boards: Array<{ provider: string; boardId: string }> } }).data.boards) {
    skipped.add(`${item.provider}:${item.boardId}`.toLowerCase());
    tracked.add(`${item.provider}:${item.boardId}`.toLowerCase());
  }
}
// Companies that Logani or a person refused after a look at the picks.
for (const line of (await readFile("data/board-index/not-wanted.txt", "utf8")).split("\n")) if (line && !line.startsWith("#")) {
  const key = line.split(",")[0].toLowerCase();
  skipped.add(key);
  tracked.add(key);
}
const freshKeys = keys.filter((key) => !skipped.has(key.toLowerCase()));
if (skipped.size) console.log(`Skipped ${keys.length - freshKeys.length} boards imported or tracked before; ${freshKeys.length} left.`);
// --first <file>: boards with a new startup role this morning (morning-boards.txt) go before all others.
// They are checked again even when an earlier run left them out: the rules and the company change.
const firstIndex = args.indexOf("--first");
const first = firstIndex >= 0
  ? (await readFile(args[firstIndex + 1], "utf8").catch(() => "")).split("\n").map((line) => line.trim()).filter((key) => key && !tracked.has(key.toLowerCase()))
  : [];
if (firstIndex >= 0) console.log(`Boards with a new startup role today: ${first.length}.`);
const others = random ? [...freshKeys].sort(() => Math.random() - 0.5) : freshKeys;
// --reviewed <file>: startups that somebody read by hand, "provider:board,website". They go before all others.
// --also <file>: boards that say they are self-funded; they come after the morning boards and need the normal proof.
// Both are also checked without a new job this week, and again until they are on the site.
async function extraBoards(flag: string) {
  const index = args.indexOf(flag);
  if (index < 0) return [];
  const text = await readFile(args[index + 1], "utf8").catch(() => "");
  return text.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#")).map((line) => line.split(","))
    .filter(([key]) => !tracked.has(key.toLowerCase()));
}
const reviewed = await extraBoards("--reviewed");
const reviewedKeys = new Set(reviewed.map(([key]) => key.toLowerCase()));
// A website from this file is a lead: the homepage must name the company.
for (const [key, website] of reviewed) if (website && !listedWebsites.has(key.toLowerCase())) listedWebsites.set(key.toLowerCase(), { website, from: "job_text" });
const also = (await extraBoards("--also")).map(([key]) => key);
// --waiting <file>: startups that found no room (or no money for the check) in an earlier run. Written again below.
const waited = (await extraBoards("--waiting")).map(([key]) => key);
if (waited.length) console.log(`Boards that waited since an earlier run: ${waited.length}.`);
if (reviewed.length || also.length) console.log(`Reviewed startups to check: ${reviewed.length}; boards that say they are self-funded: ${also.length}.`);
const boards = [...new Set([...reviewed.map(([key]) => key), ...first, ...waited, ...also, ...others])].slice(0, limit).map((key) => {
  const [provider, ...rest] = key.split(":");
  return { provider: provider as AtsProvider, boardId: rest.join(":") };
});

/** Listed (public) US/Canada companies by website domain, from Wikidata (CC0). */
async function listedDomains() {
  const query = `SELECT ?website WHERE { VALUES ?country { wd:Q30 wd:Q16 } ?item wdt:P17 ?country ; wdt:P414 ?exchange ; wdt:P856 ?website . }`;
  const url = new URL("https://query.wikidata.org/sparql");
  url.searchParams.set("query", query);
  try {
    const response = await fetch(url, { headers: { Accept: "application/sparql-results+json", "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(90_000) });
    if (!response.ok) { console.log(`listed-company query HTTP ${response.status}`); return new Set<string>(); }
    const rows = (await response.json() as { results: { bindings: Array<{ website: { value: string } }> } }).results.bindings;
    const out = new Set<string>();
    for (const row of rows) { try { out.add(registrableDomain(new URL(row.website.value).hostname)); } catch { /* skip */ } }
    return out;
  } catch (error) {
    console.log(`listed-company query failed: ${(error as Error).message}`);
    return new Set<string>();
  }
}

/**
 * Website domains of US and Canada companies with a recent raise, from our own
 * public raise list. A raise is proof that the company is a startup. Only a
 * stored domain counts, never a matching name.
 */
async function raisedDomains() {
  const base = (process.env.OH_SHI_BASE_URL?.trim() || "https://ohshi.lpbangun.workers.dev").replace(/\/+$/, "");
  const out = new Set<string>();
  try {
    for (let offset: number | null = 0; offset !== null;) {
      const response: Response = await fetch(`${base}/api/v1/raises?days=365&limit=100&offset=${offset}`, { headers: { "User-Agent": USER_AGENT, ...ownJob() }, signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { data } = await response.json() as { data: { raises: Array<{ company_domain: string | null; country: string | null }>; next_offset: number | null } };
      for (const raise of data.raises) if (raise.company_domain && (raise.country === "US" || raise.country === "CA")) out.add(registrableDomain(raise.company_domain));
      offset = data.next_offset;
      if (offset !== null) await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } catch (error) {
    // Without the list the rules stay as strict as before.
    console.log(`raise list failed: ${(error as Error).message}`);
  }
  out.delete("");
  return out;
}

/** Names of the companies on US stock markets, from the SEC (public domain). Needs SEC_USER_AGENT. */
async function secListedNames() {
  const userAgent = process.env.SEC_USER_AGENT?.trim().replace(/^["']|["']$/g, "");
  if (!userAgent) { console.log("SEC list not read: SEC_USER_AGENT is not set."); return new Set<string>(); }
  try {
    const response = await fetch("https://www.sec.gov/files/company_tickers.json", { headers: { "User-Agent": userAgent }, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return listedNameSet(Object.values(await response.json() as Record<string, { title: string }>).map((item) => item.title));
  } catch (error) {
    console.log(`SEC list failed: ${(error as Error).message}`);
    return new Set<string>();
  }
}

/**
 * Startup domains that our own registry already holds (protected route). They
 * count as proof that a company is a startup. Do not print the domains: the
 * logs of this repository are public.
 */
async function registryStartupDomains() {
  const base = process.env.OH_SHI_BASE_URL?.trim();
  const secret = process.env.OH_SHI_INGEST_TOKEN?.trim();
  if (!base || !secret) {
    console.log("Registry startup list not read: OH_SHI_BASE_URL or OH_SHI_INGEST_TOKEN is not set. The rules are stricter.");
    return new Set<string>();
  }
  try {
    const response = await fetch(new URL("/api/internal/discovery/domains", base), { headers: { "User-Agent": USER_AGENT, Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Set((await response.json() as { domains: string[] }).domains);
  } catch (error) {
    // Without the list the rules are stricter, never looser.
    console.log(`registry startup list failed: ${(error as Error).message}`);
    return new Set<string>();
  }
}

const [listed, held, raised, secNames] = await Promise.all([listedDomains(), registryStartupDomains(), raisedDomains(), secListedNames()]);
const isKnownStartup = (domain: string | null) => Boolean(domain && (held.has(domain) || raised.has(domain)));
console.log(`Listed-company domains ${listed.size}; registry startup domains ${held.size}; raised domains ${raised.size}; SEC names ${secNames.size}; boards to check ${boards.length}`);

const fetcher = pacedFetcher(fetch, { perHostMs: 1_200, timeoutMs: 15_000 });
const JOB_BOARD_SITE = /^(?:ashbyhq|greenhouse|lever|gem|rippling|hs-sites|notion|linkedin)\./;
/** The job texts of each board, for the decent-company check. */
const boardTexts = new Map<string, string[]>();
const results: Array<{ board: string; name: string; domain: string | null; jobs: number; northAmerica: number; class: BoardClass; careersUrl: string; roles: RoleMix; text: TextProof; product: ProductProof }> = [];
for (const board of boards) {
  const key = `${board.provider}:${board.boardId}`;
  const careersUrl = board.provider === "ashby" ? `https://jobs.ashbyhq.com/${board.boardId}`
    : board.provider === "lever" ? `https://jobs.lever.co/${board.boardId}`
      : isExtraAtsProvider(board.provider) ? extraCareersUrl(board.provider, board.boardId)
      : `https://job-boards.greenhouse.io/${board.boardId}`;
  let jobs = 0;
  let northAmerica = 0;
  let name = listedNames.get(key.toLowerCase()) || board.boardId;
  let domain: string | null = null;
  let roles = roleMix([]);
  let text = textProof([]);
  let product = productProof(name, []);
  try {
    const fetched = await fetchCanonicalBoard(board.provider, board.boardId, fetcher);
    jobs = fetched.jobs.length;
    const eligible = fetched.jobs.filter((job) => isNorthAmericaEligible(job));
    northAmerica = eligible.length;
    roles = roleMix(eligible.map((job) => job.title));
    text = textProof(eligible.map((job) => job.description));
    boardTexts.set(key, eligible.map((job) => job.description));
    if (northAmerica > 0) {
      if (board.provider === "ashby") {
        const organization = await ashbyOrganization(board.boardId, fetcher);
        if (organization?.name) name = organization.name;
        if (organization?.website) {
          try { domain = registrableDomain(new URL(/^https?:/i.test(organization.website) ? organization.website : `https://${organization.website}`).hostname) || null; } catch { domain = null; }
        }
      } else if (board.provider === "greenhouse") {
        name = (await greenhouseBoardName(board.boardId, fetcher)) || name;
      }
      // Lever gives no company name or website: the homepage check below must
      // name the company from the board name alone.
      const listedSite = listedWebsites.get(key.toLowerCase());
      if (!domain && listedSite && listedSite.from !== "job_text") {
        // The board's own job links (or an open list) point at this site.
        try { domain = registrableDomain(new URL(/^https?:/i.test(listedSite.website) ? listedSite.website : `https://${listedSite.website}`).hostname) || null; } catch { domain = null; }
      }
      // Some Ashby companies give their job board as the website.
      if (domain && JOB_BOARD_SITE.test(domain)) domain = null;
      if (!domain) {
        // The company's own homepage must name it (same check as raise domains).
        // A site seen in the job text is only a lead: the homepage check decides.
        const evidence = listedSite ? [/^https?:/i.test(listedSite.website) ? listedSite.website : `https://${listedSite.website}`] : [];
        const outcome = await resolveRaiseDomain({ companyName: name, evidence }, fetcher, { maxCandidates: 4 });
        domain = outcome.domain;
      }
      product = productProof(name, eligible);
    }
  } catch { /* board did not answer: counted as no jobs */ }
  name = boardCompanyName(name);
  const boardClass = classifyBoard({ provider: board.provider, name, domain, northAmericaJobs: northAmerica, listedCompany: isListedName(name, secNames, domain) || Boolean(domain && listed.has(domain)), knownStartup: isKnownStartup(domain) || reviewedKeys.has(key.toLowerCase()), roles, text, product }, sizeLimits);
  results.push({ board: key, name, domain, jobs, northAmerica, class: boardClass, careersUrl, roles, text, product });
  console.log(`${boardClass.padEnd(24)} ${key} "${name}" ${domain || "-"} na=${northAmerica}/${jobs} known=${isKnownStartup(domain) ? 1 : 0} text=${text.startup.toFixed(1)}/${text.agency.toFixed(1)} tech=${roles.tech.toFixed(1)} product=${product.product.toFixed(1)}/${product.growing.toFixed(1)}`);
}

// Second pass: what Wikidata says about each kept company (listed, founded,
// parent company, employees). One query per 30 companies.
const useDecent = args.includes("--decent");
const isProven = (item: (typeof results)[number]) => isKnownStartup(item.domain) || reviewedKeys.has(item.board.toLowerCase());
// A company that has no proof yet, but still hires, gets a chance in the decent-company check.
const canBeDecent = (item: (typeof results)[number]) => useDecent && !isProven(item) && Boolean(item.domain)
  && (item.class === "startup" || (item.class === "needs_evidence" && item.product.jobs >= 3 && item.product.recentJobs >= 2));
const kept = results.filter((item) => item.domain && (item.class === "startup" || canBeDecent(item)));
const facts = await wikidataCompanyFacts(kept.map((item) => ({ name: item.name, domain: item.domain as string })), fetch, registrableDomain, USER_AGENT);
for (const item of kept) {
  const fact = facts.get(item.domain as string);
  if (!fact) continue;
  const next = classifyBoard({ provider: item.board.split(":")[0], name: item.name, domain: item.domain, northAmericaJobs: item.northAmerica, listedCompany: fact.listed, foundedYear: fact.foundedYear, hasParent: fact.hasParent, employees: fact.employees, knownStartup: isKnownStartup(item.domain) || reviewedKeys.has(item.board.toLowerCase()), roles: item.roles, text: item.text, product: item.product }, sizeLimits);
  if (next !== item.class) console.log(`wikidata ${item.board} "${item.name}" ${item.domain} -> ${next} ${JSON.stringify(fact)}`);
  item.class = next;
}

// Third pass: is the company decent? It decides alone for a company without a known raise.
/** Not checked because the money of the day is used: the next run takes them again. */
const unchecked = new Set<string>();
if (useDecent) {
  const listIndex = args.indexOf("--decent-list");
  const wanted = listIndex >= 0 && mode === "dry-run" ? Number(args[listIndex + 1]) : Infinity;
  const judge = await openDecentJudge({ maxUsd: wanted === Infinity ? DECENT_USD_PER_DAY : 0.04 });
  const candidates = results.filter(canBeDecent);
  let passed = 0;
  let read = 0;
  try {
    for (const item of candidates) {
      if (passed >= wanted) break;
      const before = item.class;
      const { answer: judged, by, answers, pitch } = await judge.judge(item.name, item.domain as string, boardTexts.get(item.board) || []);
      read += 1;
      const answer = decentWithProof(judged, answers, before === "startup");
      if (by === "limit") unchecked.add(item.board);
      item.class = answer === "yes" ? "startup" : answer === "no" ? "not_decent" : "needs_evidence";
      if (answer === "yes") passed += 1;
      console.log(`DECENT ${answer.padEnd(7)} ${by} was=${before} ${item.board} "${item.name}" ${item.domain} na=${item.northAmerica} ${JSON.stringify(answers)} | ${pitch}`);
    }
  } finally {
    await judge.save();
  }
  console.log(`Decent-company check: ${read} of ${candidates.length} read, ${passed} pass, ${unchecked.size} wait for money, $${judge.spent().toFixed(4)}.`);
}

const counts = results.reduce<Record<string, { boards: number; jobs: number }>>((sum, item) => {
  sum[item.class] = sum[item.class] || { boards: 0, jobs: 0 };
  sum[item.class].boards += 1;
  sum[item.class].jobs += item.northAmerica;
  return sum;
}, {});
console.log(`Classes: ${JSON.stringify(counts)}`);
await writeFile("board-index-results.json", JSON.stringify(results, null, 1));

/** Startups that found no room today. They are not recorded as checked, so the next run takes them again. */
const waiting = new Set<string>(unchecked);
let startups = results.filter((item) => item.class === "startup" && item.domain);
// --max-open-jobs N: keep the site under N open jobs (the jobs of these boards
// go live after discovery, so the room is counted now, before the write).
const maxOpenIndex = args.indexOf("--max-open-jobs");
if (maxOpenIndex >= 0) {
  const cap = Number(args[maxOpenIndex + 1]);
  const site = (process.env.OH_SHI_BASE_URL || "https://ohshi.lpbangun.workers.dev").replace(/\/$/, "");
  const coverage = await (await fetch(`${site}/api/v1/coverage`, { headers: ownJob(), signal: AbortSignal.timeout(60_000) })).json() as { data?: { verifiedOpenJobs?: number }; verifiedOpenJobs?: number };
  const open = Number((coverage.data || coverage).verifiedOpenJobs);
  if (!Number.isFinite(open) || !Number.isFinite(cap)) throw new Error("Cannot read open jobs for --max-open-jobs.");
  // --max-new-jobs N: grow in daily steps, so that a load problem shows before the site is full.
  const newIndex = args.indexOf("--max-new-jobs");
  const daily = newIndex >= 0 ? Number(args[newIndex + 1]) : Infinity;
  if (Number.isNaN(daily)) throw new Error("--max-new-jobs needs a number.");
  let room = Math.min(cap - open, daily);
  const fitting: typeof startups = [];
  for (const item of startups) { if (item.northAmerica <= room) { fitting.push(item); room -= item.northAmerica; } else waiting.add(item.board); }
  console.log(`Open jobs ${open}, cap ${cap}, at most ${daily} new today: ${fitting.length} of ${startups.length} startups fit.`);
  startups = fitting;
}
console.log(`Startups to import: ${startups.length} boards, ${startups.reduce((sum, item) => sum + item.northAmerica, 0)} US/Canada jobs.`);
if (mode === "dry-run") process.exit(0);

const baseUrl = process.env.OH_SHI_BASE_URL?.trim();
const token = process.env.OH_SHI_INGEST_TOKEN?.trim();
if (!baseUrl || !token) throw new Error("OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN are required.");
const observedAt = new Date().toISOString();
const records = startups.map((item) => boardIndexEvidence({ name: item.name, domain: item.domain as string, provider: item.board.split(":")[0], boardId: item.board.split(":").slice(1).join(":"), careersUrl: item.careersUrl, observedAt }));
for (let index = 0; index < records.length; index += 250) {
  const response = await fetch(new URL("/api/internal/discovery/domains", baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ cohort: "board-index", records: records.slice(index, index + 250) }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = await response.text();
  if (response.status !== 202) throw new Error(`Import failed at ${index}: HTTP ${response.status}: ${body.slice(0, 300)}`);
  const receipt = JSON.parse(body).receipt || {};
  console.log(`Batch ${index / 250 + 1}: ${receipt.accepted ?? "?"} accepted, ${receipt.rejectedRecords ?? 0} rejected.`);
  await new Promise((resolve) => setTimeout(resolve, 5_000));
}

// --record <file>: add every board checked in this run (not the startups that wait for room), so that the next daily
// run takes new boards. Delete the file to check all boards again (after a
// rule change).
const waitingIndex = args.indexOf("--waiting");
if (waitingIndex >= 0) {
  const read = new Set(results.map((item) => item.board.toLowerCase()));
  const next = [...waiting, ...waited.filter((key) => !read.has(key.toLowerCase()))];
  await writeFile(args[waitingIndex + 1], next.join("\n") + "\n");
}
const recordIndex = args.indexOf("--record");
if (recordIndex >= 0) {
  const { appendFile } = await import("node:fs/promises");
  await appendFile(args[recordIndex + 1], results.map((item) => item.board).filter((board) => !waiting.has(board)).join("\n") + "\n");
  console.log(`Recorded ${results.length - waiting.size} checked boards in ${args[recordIndex + 1]}. ${waiting.size} companies wait for room or for the check.`);
}
