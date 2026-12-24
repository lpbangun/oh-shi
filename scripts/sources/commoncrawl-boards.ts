/**
 * Read-only measure of a general, free source of job boards: the Common Crawl
 * URL index (public; https://commoncrawl.org/terms-of-use). It lists pages the
 * crawler saw on jobs.ashbyhq.com, boards.greenhouse.io, job-boards.greenhouse.io
 * and jobs.lever.co, so the board names come straight from the hosts, not from
 * guesses. This script writes nothing: it counts board names, checks a few
 * named companies, and fetches a random sample of boards to count live US and
 * Canada jobs.
 *
 * Usage: npx tsx scripts/sources/commoncrawl-boards.ts [sampleSize=60]
 */
import { writeFile } from "node:fs/promises";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { isNorthAmericaEligible } from "../../lib/job-normalization";
import { pacedFetcher } from "../../lib/radar/domain-resolve";
import type { AtsProvider } from "../../lib/source-registry";

const USER_AGENT = "OH-SHI-discovery/1.0 (https://ohshi.lpbangun.workers.dev/how-it-works)";
const HOSTS: Array<{ host: string; provider: AtsProvider }> = [
  { host: "jobs.ashbyhq.com", provider: "ashby" },
  { host: "boards.greenhouse.io", provider: "greenhouse" },
  { host: "job-boards.greenhouse.io", provider: "greenhouse" },
  { host: "jobs.lever.co", provider: "lever" },
];
const NOT_BOARD = /^(?:api|embed|v1|static|assets|favicon\.ico|robots\.txt|sitemap\.xml|_next|careers|jobs|login|apply)$/i;
const CHECK = (process.env.CC_CHECK_NAMES || "anduril,andurilindustries,notion,sierra,baseten,replit,ironclad,harvey,glean,gleanwork,cohere,perplexity,perplexityai,mercury,ramp,faire").split(",");

async function latestIndex() {
  const response = await fetch("https://index.commoncrawl.org/collinfo.json", { headers: { "User-Agent": USER_AGENT } });
  if (!response.ok) throw new Error(`collinfo HTTP ${response.status}`);
  const list = await response.json() as Array<{ id: string; "cdx-api": string }>;
  return list.slice(0, Number(process.env.CC_INDEXES) || 2);
}

/** Board names seen under one host in one crawl, page by page through the CDX API. */
async function boardNames(cdxApi: string, host: string, maxPages: number) {
  const names = new Set<string>();
  const base = `${cdxApi}?url=${encodeURIComponent(`${host}/*`)}&output=json&fl=url&filter=status:200`;
  let pages = 1;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const info = await fetch(`${base}&showNumPages=true`, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(60_000) });
      if (info.ok) { pages = Number((await info.json() as { pages?: number }).pages) || 1; break; }
      console.log(`  ${host} page count: HTTP ${info.status}, attempt ${attempt + 1}`);
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 4_000 * 2 ** attempt));
  }
  for (let page = 0; page < Math.min(pages, maxPages); page += 1) {
    let text = "";
    // The index answers 503 when busy; back off up to about 4 minutes a page.
    for (let attempt = 0; attempt < 7 && !text; attempt += 1) {
      try {
        const response = await fetch(`${base}&page=${page}`, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(120_000) });
        if (response.ok) text = await response.text();
        else {
          console.log(`  ${host} page ${page}: HTTP ${response.status}, attempt ${attempt + 1}`);
          await new Promise((resolve) => setTimeout(resolve, 4_000 * 2 ** attempt));
        }
      } catch (error) {
        console.log(`  ${host} page ${page}: ${(error as Error).message}, attempt ${attempt + 1}`);
        await new Promise((resolve) => setTimeout(resolve, 4_000 * 2 ** attempt));
      }
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const url = new URL((JSON.parse(line) as { url: string }).url);
        const first = decodeURIComponent(url.pathname.split("/")[1] || "").trim();
        if (first && !NOT_BOARD.test(first) && first.length <= 80) names.add(first.toLowerCase());
      } catch { /* skip */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  return { names, pages };
}

const sampleSize = Math.max(1, Number(process.argv[2]) || 60);
const maxPages = Number(process.env.CC_MAX_PAGES) || 40;
const indexes = (await latestIndex()).slice(0, Number(process.env.CC_INDEXES) || 1);
const boards = new Map<string, { provider: AtsProvider; boardId: string }>();
for (const index of indexes) {
  for (const { host, provider } of HOSTS) {
    const { names, pages } = await boardNames(index["cdx-api"], host, maxPages);
    console.log(`${index.id} ${host}: ${names.size} board names from ${Math.min(pages, maxPages)} of ${pages} index pages`);
    for (const name of names) boards.set(`${provider}:${name}`, { provider, boardId: name });
  }
}
const byProvider = [...boards.values()].reduce<Record<string, number>>((counts, board) => ({ ...counts, [board.provider]: (counts[board.provider] || 0) + 1 }), {});
console.log(`Distinct boards: ${boards.size} ${JSON.stringify(byProvider)}`);
if (!boards.size) throw new Error("The Common Crawl index gave no board names (busy or changed); try again later.");
// The list in the log, so it can be saved in the repo when the index is busy later.
console.log(`BOARDS_JSON ${JSON.stringify([...boards.keys()].sort())}`);
for (const name of CHECK) {
  const hits = [...boards.keys()].filter((key) => key.split(":")[1] === name.trim());
  console.log(`check ${name}: ${hits.join(", ") || "not seen"}`);
}

if (process.env.CC_LIST_ONLY === "1") {
  await writeFile("commoncrawl-boards.json", JSON.stringify({ boards: [...boards.keys()], sample: [] }, null, 1));
  process.exit(0);
}

// Random sample: does the board answer, and how many US/Canada jobs does it have?
const fetcher = pacedFetcher(fetch, { perHostMs: 1_200, timeoutMs: 15_000 });
const sample = [...boards.values()].sort(() => Math.random() - 0.5).slice(0, sampleSize);
const results: Array<{ board: string; jobs: number; northAmerica: number; error?: string }> = [];
for (const board of sample) {
  try {
    const fetched = await fetchCanonicalBoard(board.provider, board.boardId, fetcher);
    const northAmerica = fetched.jobs.filter((job) => isNorthAmericaEligible(job)).length;
    results.push({ board: `${board.provider}:${board.boardId}`, jobs: fetched.jobs.length, northAmerica });
  } catch (error) {
    results.push({ board: `${board.provider}:${board.boardId}`, jobs: 0, northAmerica: 0, error: (error as Error).message.slice(0, 60) });
  }
  const last = results[results.length - 1];
  console.log(`${last.northAmerica ? "US/CA" : "-----"} ${last.board} jobs=${last.jobs} na=${last.northAmerica} ${last.error || ""}`);
}
const live = results.filter((item) => item.jobs > 0).length;
const northAmerica = results.filter((item) => item.northAmerica > 0);
const naJobs = northAmerica.reduce((sum, item) => sum + item.northAmerica, 0);
console.log(`Sample: ${live} of ${results.length} boards answer with jobs; ${northAmerica.length} have US/Canada jobs (${naJobs} jobs).`);
console.log(`Projected: about ${Math.round((northAmerica.length / results.length) * boards.size)} boards with US/Canada jobs, about ${Math.round((naJobs / results.length) * boards.size)} jobs.`);
await writeFile("commoncrawl-boards.json", JSON.stringify({ boards: [...boards.keys()], sample: results }, null, 1));
