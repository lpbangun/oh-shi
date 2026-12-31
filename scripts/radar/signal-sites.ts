/**
 * A second, free look for the website of an Early signals company. No AI and
 * no paid call: the rule lives in lib/radar/signal-site.ts.
 *
 *   pnpm exec tsx scripts/radar/signal-sites.ts [--dry-run]
 *   pnpm exec tsx scripts/radar/signal-sites.ts --known
 *
 * --known is a test of the rule and never writes: it looks up statements that
 * already have a domain as if they had none, and compares the answers.
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN, TINYFISH_API_KEY, RAISE_LOOKUP_WRITE.
 */
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { registrableDomain } from "../../lib/domain-registry";
import { withoutNotReadHosts } from "../../lib/not-read-hosts";
import { nameKey } from "../../lib/people/board";
import { validateStatement, type HiringStatement } from "../../lib/people/store";
import { pacedFetcher } from "../../lib/radar/domain-resolve";
import { parseTinyfishSearch } from "../../lib/radar/news-search";
import { findSignalSite, type OwnCompany } from "../../lib/radar/signal-site";
import type { AtsProvider } from "../../lib/source-registry";

const env = process.env;
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const knownMode = args.includes("--known");
const deadline = Date.now() + 15 * 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type CompanyRow = { id: string; name: string; domain: string | null };
type BoardRow = { companyId: string; provider: AtsProvider; boardId: string; enabled: boolean };

async function api<T>(pathname: string, body?: unknown): Promise<T> {
  const base = (env.OH_SHI_BASE_URL || "").trim().replace(/\/+$/, "");
  const token = env.OH_SHI_INGEST_TOKEN || "";
  if (!base || !token) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");
  const response = await fetch(`${base}${pathname}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* released */ }
    throw new Error(`${pathname} -> HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

async function readOwnCompanies() {
  const byName = new Map<string, CompanyRow[]>();
  for (let offset: number | null = 0; offset !== null;) {
    const page: { rows: CompanyRow[]; next_offset: number | null } = await api(`/api/internal/radar/context?part=companies&offset=${offset}`);
    for (const row of page.rows) {
      if (!row.domain) continue;
      const key = nameKey(row.name);
      const rows = byName.get(key) || [];
      rows.push(row);
      byName.set(key, rows);
    }
    offset = page.next_offset;
  }
  return byName;
}

let nextSearch = 0;
let refusals = 0;
let searches = 0;
let searchQueue: Promise<unknown> = Promise.resolve();
/** TinyFish, like searchWeb in people.ts: one search each 2.1 seconds; 3 refusals stop them. */
async function searchWeb(query: string): Promise<Array<{ title: string; url: string; snippet: string }>> {
  if (!env.TINYFISH_API_KEY || refusals >= 3) return [];
  const task = searchQueue.then(async () => {
    if (!env.TINYFISH_API_KEY || refusals >= 3 || Date.now() >= deadline) return [];
    const wait = nextSearch - Date.now();
    if (wait > 0) await sleep(wait);
    nextSearch = Date.now() + 2_100;
    searches += 1;
    const url = new URL("https://api.search.tinyfish.ai");
    url.search = new URLSearchParams({ query, language: "en", location: "US" }).toString();
    try {
      const response = await fetch(url, { headers: { "X-API-Key": env.TINYFISH_API_KEY!, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) {
        refusals += 1;
        try { await response.body?.cancel(); } catch { /* released */ }
        if (refusals === 3) console.warn("search paused: 3 refusals in a row");
        return [];
      }
      refusals = 0;
      return parseTinyfishSearch(await response.json(), new Date()).map(({ title, url: link, snippet }) => ({ title, url: link, snippet }));
    } catch {
      refusals += 1;
      if (refusals === 3) console.warn("search paused: 3 failures in a row");
      return [];
    }
  });
  searchQueue = task.then(() => undefined, () => undefined);
  return task;
}

async function main() {
  const write = !dryRun && !knownMode && (env.RAISE_LOOKUP_WRITE || "").trim().toLowerCase() === "on";
  const { statements } = await api<{ statements: HiringStatement[] }>("/api/internal/people");
  const targets = statements.filter((item) => (knownMode ? Boolean(item.companyDomain) : !item.companyDomain));
  const companiesByName = await readOwnCompanies();
  const boardsByCompany = new Map<string, Array<{ provider: AtsProvider; boardId: string }>>();
  const { data } = await api<{ data: { boards: BoardRow[] } }>("/api/v1/boards");
  for (const board of data.boards) {
    if (!board.enabled || board.provider === "manual") continue;
    const boards = boardsByCompany.get(board.companyId) || [];
    boards.push({ provider: board.provider, boardId: board.boardId });
    boardsByCompany.set(board.companyId, boards);
  }
  const fetcher = pacedFetcher(withoutNotReadHosts(), { perHostMs: 800, timeoutMs: 15_000 });
  const titleCache = new Map<string, Promise<string[]>>();
  const titlesFor = (companyId: string) => {
    const known = titleCache.get(companyId);
    if (known) return known;
    const pending = (async () => {
      const titles: string[] = [];
      for (const board of boardsByCompany.get(companyId) || []) {
        try {
          const { jobs } = await fetchCanonicalBoard(board.provider, board.boardId, fetcher);
          titles.push(...jobs.map((job) => job.title));
        } catch { /* one unreadable board does not hide another */ }
      }
      return titles;
    })();
    titleCache.set(companyId, pending);
    return pending;
  };
  const ownFor = async (companyName: string): Promise<OwnCompany[]> => {
    const rows = companiesByName.get(nameKey(companyName)) || [];
    return Promise.all(rows.map(async (row) => ({ domain: row.domain!, jobTitles: await titlesFor(row.id) })));
  };
  const counts = { looked: 0, found: 0, no_proof: 0, two_companies: 0, no_candidate: 0 };
  const known = { same: 0, another: 0, none: 0 };
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < targets.length) {
      if (Date.now() >= deadline) break;
      const statement = targets[next++];
      const company = statement.companyName;
      counts.looked += 1;
      let result;
      try {
        const ours = await ownFor(company);
        result = await findSignalSite(
          { companyName: company, personName: statement.personName, roles: statement.roles },
          { fetcher, search: env.TINYFISH_API_KEY ? searchWeb : undefined, ours },
        );
      } catch {
        console.log(`${company}: error`);
        process.exitCode = 1;
        continue;
      }
      if (result.reason === "no_proof") counts.no_proof += 1;
      else if (result.reason === "two_companies") counts.two_companies += 1;
      else if (result.reason === "no_candidate") counts.no_candidate += 1;
      if (result.reason !== "accepted" || !result.domain) {
        if (knownMode) {
          known.none += 1;
          console.log(`${company}: has ${statement.companyDomain}, none (${result.reason})`);
        } else console.log(`${company}: ${result.reason}`);
        continue;
      }
      counts.found += 1;
      if (knownMode) {
        if (registrableDomain(result.domain) === registrableDomain(statement.companyDomain!)) known.same += 1;
        else {
          known.another += 1;
          console.log(`${company}: has ${statement.companyDomain}, found ${result.domain} by ${result.proof}`);
        }
        continue;
      }
      console.log(`${company}: found ${result.domain} by ${result.proof}`);
      const record = validateStatement({ ...statement, companyDomain: result.domain });
      if (typeof record === "string") {
        console.log(`${company}: invalid statement (${record})`);
        continue;
      }
      if (!write) continue;
      try {
        await api("/api/internal/people", { kind: "statements", records: [record] });
      } catch {
        console.log(`${company}: write failed`);
        process.exitCode = 1;
      }
    }
  }));
  if (knownMode) console.log(`known sites: same=${known.same} another=${known.another} none=${known.none}`);
  console.log(`signal sites: looked=${counts.looked} found=${counts.found} no_proof=${counts.no_proof} two_companies=${counts.two_companies} no_candidate=${counts.no_candidate} searches=${searches}`);
}

main().then(() => process.exit(), (error) => {
  const message = error instanceof Error ? error.message : "";
  console.error(message.startsWith("Set OH_SHI") || message.startsWith("/api/") ? message : "signal sites failed");
  process.exit(1);
});
