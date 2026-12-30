/**
 * Read-only check: does each job board on the live site belong to the company
 * that shows it? Writes board-owners.csv with the boards that need a look.
 *   pnpm exec tsx scripts/sources/check-board-owners.ts [out.csv]
 */
import { writeFile } from "node:fs/promises";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { ashbyOrganization, greenhouseBoardName } from "../../lib/ats-slug-probe";
import { boardOwner } from "../../lib/board-identity";
import { probeCanonicalSource } from "../../lib/canonical-source-discovery";
import { registrableDomain } from "../../lib/domain-registry";
import type { AtsProvider } from "../../lib/source-registry";

const site = (process.env.OH_SHI_BASE_URL?.trim() || "https://ohshi.lpbangun.workers.dev").replace(/\/+$/, "");
const headers = { "User-Agent": "OH-SHI-discovery/1.0" };
type Company = { id: string; name: string; domain: string; openJobCount: number };
type Board = { companyId: string; provider: string; boardId: string; enabled: boolean };
const read = async (path: string) => {
  const response = await fetch(`${site}${path}`, { headers, signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
};
const companies = new Map((await (await read("/exports/companies.jsonl")).text()).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Company).map((company) => [company.id, company]));
const boards = ((await (await read("/api/v1/boards")).json()) as { data: { boards: Board[] } }).data.boards
  .filter((board) => board.enabled && board.provider !== "yc" && board.provider !== "structured" && companies.has(board.companyId));

/** Where the website really is: getacme.com can lead to acme.com. */
async function landsOn(domain: string) {
  try {
    const response = await fetch(`https://${domain}/`, { headers, redirect: "follow", signal: AbortSignal.timeout(12_000) });
    await response.body?.cancel();
    return registrableDomain(new URL(response.url).hostname);
  } catch { return ""; }
}

const words = (html: string) => html.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
/** What the company says it does, on its own home page: a person compares it with the jobs. */
async function pitch(domain: string) {
  try {
    const response = await fetch(`https://${domain}/`, { headers, redirect: "follow", signal: AbortSignal.timeout(12_000) });
    const html = (await response.text()).slice(0, 300_000);
    const title = html.match(/<title[^>]*>([^<]*)/i)?.[1] || "";
    const about = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=(["'])([\s\S]*?)\1/i)?.[2] || "";
    return words(`${title} | ${about}`).slice(0, 220);
  } catch { return ""; }
}

type Row = { verdict: string; name: string; domain: string; board: string; jobs: number; boardName: string; boardSite: string; ownSite: string; titles: string; sitePitch: string; boardPitch: string };
const rows: Row[] = [];
async function check(board: Board) {
  const company = companies.get(board.companyId)!;
  const provider = board.provider as AtsProvider;
  const key = `${board.provider}:${board.boardId}`;
  const row: Row = { verdict: "", name: company.name, domain: company.domain, board: key, jobs: 0, boardName: "", boardSite: "", ownSite: "", titles: "", sitePitch: "", boardPitch: "" };
  try {
    const { jobs } = await fetchCanonicalBoard(provider, board.boardId, fetch, 30_000);
    row.jobs = jobs.length;
    row.titles = jobs.slice(0, 5).map((job) => job.title).join(" / ");
    const organization = provider === "ashby" ? await ashbyOrganization(board.boardId, fetch) : null;
    row.boardName = organization?.name || (provider === "greenhouse" ? await greenhouseBoardName(board.boardId, fetch) : "");
    const owner = boardOwner({ domain: company.domain, website: organization?.website, jobTexts: jobs.map((job) => job.description) });
    row.verdict = owner.verdict;
    row.boardSite = owner.site || "";
    if (owner.verdict !== "own") {
      if (owner.site) {
        const [mine, theirs] = await Promise.all([landsOn(company.domain), landsOn(owner.site)]);
        if (mine && mine === theirs) row.verdict = "own";
      }
      if (row.verdict !== "own") {
        const probe = await probeCanonicalSource(`https://${company.domain}`, { includeStructured: false, maxPages: 5 }).catch(() => null);
        row.ownSite = (probe?.candidates || []).map((item) => `${item.provider}:${item.boardId}`).join(" ");
        if (row.ownSite.toLowerCase().split(" ").includes(key.toLowerCase())) row.verdict = "own";
      }
      if (row.verdict !== "own") {
        row.sitePitch = await pitch(company.domain);
        const text = words(jobs[0]?.description || "");
        row.boardPitch = text.slice(Math.max(0, text.search(/\bAbout\b/i))).slice(0, 220);
      }
    }
  } catch (error) {
    row.verdict = "not_read";
    row.ownSite = String(error).slice(0, 80);
  }
  rows.push(row);
}

// Each provider has its own queue, so that a slow one does not hold the others.
await Promise.all([...new Set(boards.map((board) => board.provider))].map(async (provider) => {
  const queue = boards.filter((board) => board.provider === provider);
  await Promise.all(Array.from({ length: 6 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await check(next); }));
}));

const order = ["other", "similar", "unknown", "not_read", "own"];
rows.sort((left, right) => order.indexOf(left.verdict) - order.indexOf(right.verdict) || right.jobs - left.jobs);
const cell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
const columns: Array<keyof Row> = ["verdict", "jobs", "name", "domain", "board", "boardName", "boardSite", "ownSite", "titles", "sitePitch", "boardPitch"];
const lines = rows.filter((row) => row.verdict !== "own").map((row) => columns.map((column) => cell(row[column])).join(","));
await writeFile(process.argv[2] || "board-owners.csv", `${columns.join(",")}\n${lines.join("\n")}\n`);
console.log(`Boards ${rows.length}: ${order.map((verdict) => `${verdict} ${rows.filter((row) => row.verdict === verdict).length}`).join(", ")}.`);
for (const line of lines) console.log(`OWNER ${line}`);
