/**
 * Raise -> website -> careers page or job board -> open roles, for recent
 * raises. Free: SEC filings, TinyFish search (own key), the
 * companies' own pages and public job feeds. No AI and no paid call.
 *
 *   pnpm exec tsx scripts/radar/raise-lookup.ts --sample <file.json> [--set A]   (reads only, prints a report)
 *   pnpm exec tsx scripts/radar/raise-lookup.ts --daily                          (every raise of the last 30 days, see below)
 *
 * --daily checks each raise of the last 30 days that is not on the site yet, once
 * a day, and then older ones. A website that an earlier run proved needs no new
 * search. The result and time of each check go to the table raise_checks. It
 * sends results to the site only when RAISE_LOOKUP_WRITE=on; otherwise it
 * prints what it would send. The run is red when less than 80% of these raises
 * have a check from the last 24 hours, so the clock starts it again. The site keeps its own checks: the Worker reads
 * the board or careers page again before it publishes a company.
 *
 *   pnpm exec tsx scripts/radar/raise-lookup.ts --own-boards <file.json>         (reads only)
 *
 * --own-boards takes companies whose website we know ({name, domain, websiteUrl})
 * and finds the board or careers page of each company itself. It never opens a
 * page of Y Combinator, and it prints the titles of the jobs that it finds.
 *
 *   pnpm exec tsx scripts/radar/raise-lookup.ts --companies                      (daily, after --daily)
 *
 * --companies does the same for the companies on the site that have only their Y Combinator
 * page as a source, each one every 14 days, and sends what it finds like --daily.
 *
 * Env: TINYFISH_API_KEY, SEC_USER_AGENT, HEADLESS_CHANNEL / HEADLESS_EXECUTABLE,
 *   LOOKUP_CONCURRENCY (6), LOOKUP_DEADLINE_MIN (40)
 *   --daily: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN, RAISE_LOOKUP_WRITE, LOOKUP_LIMIT (400; --companies 150),
 *   LOOKUP_DAYS (100), LOOKUP_MAX_OPEN_JOBS (25000, the owner's limit of 26 Dec 2026; board imports add jobs too), RADAR_CACHE_DIR (.radar-cache)
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { ashbyOrganization } from "../../lib/ats-slug-probe";
import { registrableDomain } from "../../lib/domain-registry";
import { isNotReadHost, NOT_READ_CHROME_ARGS, withoutNotReadHosts } from "../../lib/not-read-hosts";
import { embeddedJobIds, openRolesLinks, rolesFromCareersPage, samePageText, saysItHires, type PageRole } from "../../lib/careers-page-roles";
import { pickCareersLink } from "../../lib/headless-detect";
import { findCompanySite, formDContact, shortName, type SiteOutcome, guessedBoardIsCompany, linkedBoardIsCompany, type FormDContact, type RaiseFacts, type SearchHit } from "../../lib/radar/company-site";
import { pacedFetcher } from "../../lib/radar/domain-resolve";
import { PlaywrightDriver, RobotsGuardedDriver } from "../../lib/radar/free-check/driver";
import { htmlToText } from "../../lib/radar/free-check/text";
import { parseTinyfishSearch } from "../../lib/radar/news-search";
import { MAX_CHECKS, type RaiseCheck, type StoredCheck } from "../../lib/radar/raise-checks";
import {
  boardResult, checkedToday, checkOutcome, companiesWithoutOwnBoard, domainRecord, knownSite, raiseKey, raisesToLookUp, storedSiteDiffers, withinJobRoom,
  type CheckFacts, type LookupFinding, type LookupRaise, type LookupState,
} from "../../lib/radar/raise-lookup-plan";
import { resolveCompany, type ResolveResult } from "../../lib/sources/registry";
import { makeContext, nodeAdapters, pool, summary, writeReport } from "../sources/shared";


const env = process.env;
const args = process.argv.slice(2);
const flag = (name: string) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined; };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * TinyFish allows 30 searches a minute and 500 an hour. The daily run makes
 * more than 400, so it keeps to the hourly limit; a small sample goes faster.
 */
const SEARCH_GAP_MS = process.argv.includes("--daily") ? 7_500 : 2_100;
let nextSearch = 0;
const searchErrors = new Map<string, number>();
async function search(query: string): Promise<SearchHit[] | null> {
  if (!env.TINYFISH_API_KEY) throw new Error("TINYFISH_API_KEY is not set");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const at = Math.max(Date.now(), nextSearch);
    nextSearch = at + SEARCH_GAP_MS;
    await sleep(at - Date.now());
    const url = new URL("https://api.search.tinyfish.ai");
    url.searchParams.set("query", query);
    url.searchParams.set("language", "en");
    url.searchParams.set("location", "US");
    try {
      const response = await fetch(url, { headers: { "X-API-Key": env.TINYFISH_API_KEY, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
      if (response.ok) return parseTinyfishSearch(await response.json(), new Date()).map(({ title, url: link, snippet }) => ({ title, url: link, snippet }));
      const reason = `http_${response.status}`;
      searchErrors.set(reason, (searchErrors.get(reason) || 0) + 1);
      await response.body?.cancel();
      if (response.status !== 429 && response.status < 500) return null;
      nextSearch = Math.max(nextSearch, Date.now() + 30_000);
    } catch (error) {
      const reason = (error as Error).message.slice(0, 60);
      searchErrors.set(reason, (searchErrors.get(reason) || 0) + 1);
    }
  }
  return null;
}

/** The terms of Y Combinator do not allow our reading, so this script opens none of its pages. */
const allowedFetch = withoutNotReadHosts();

async function contactFor(raise: LookupRaise): Promise<FormDContact | null> {
  const filing = raise.evidence.find((url) => /sec\.gov\/Archives\/.*primary_doc\.xml/.test(url));
  if (!filing || !env.SEC_USER_AGENT) return null;
  const response = await fetch(filing, { headers: { "User-Agent": env.SEC_USER_AGENT }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) { await response.body?.cancel(); return null; }
  return formDContact(await response.text());
}

/** A guessed address must name the company's website; a board that the company links must not be its investor's board. */
async function boardFits(companyName: string, domain: string, guessed: boolean, board: NonNullable<ResolveResult["board"]>, fetcher: typeof fetch) {
  if (!guessed && linkedBoardIsCompany({ companyName, siteDomain: domain, boardId: board.boardId, jobTexts: [] })) return true;
  const jobs = await fetchCanonicalBoard(board.provider, board.boardId, fetcher);
  const jobTexts = jobs.jobs.map((job) => `${job.title} ${htmlToText(job.description)}`);
  if (!guessed) return linkedBoardIsCompany({ companyName, siteDomain: domain, boardId: board.boardId, jobTexts });
  const organization = board.provider === "ashby" ? await ashbyOrganization(board.boardId, fetcher) : null;
  return guessedBoardIsCompany({ siteDomain: domain, boardWebsite: organization?.website || null, jobTexts });
}

/** The company draws its own page but its job links carry the job numbers of its Ashby or Greenhouse board: a board that holds one of them is its own. */
async function boardFromJobIds(companyName: string, domain: string, roles: PageRole[], fetcher: typeof fetch): Promise<ResolveResult["board"]> {
  const ids = embeddedJobIds(roles);
  const name = shortName(companyName);
  const slugs = [...new Set([domain.split(".")[0], name, name.replace(/\s+/g, ""), name.replace(/\s+/g, "-")].map((slug) => slug.trim()).filter(Boolean))];
  for (const provider of ["ashby", "greenhouse"] as const) {
    if (!ids[provider].length) continue;
    for (const slug of slugs) {
      const board = await fetchCanonicalBoard(provider, slug, fetcher).catch(() => null);
      if (!board?.jobs.some((job) => ids[provider].includes(job.externalId))) continue;
      const careersUrl = provider === "ashby" ? `https://jobs.ashbyhq.com/${encodeURIComponent(slug)}` : `https://boards.greenhouse.io/${encodeURIComponent(slug)}`;
      return { provider, boardId: slug, careersUrl, jobs: board.jobs.length } as NonNullable<ResolveResult["board"]>;
    }
  }
  return null;
}

type CareersRead = { url: string | null; roles: PageRole[]; text: string; error: string | null; listLinks: string[] };

async function readCareers(websiteUrl: string, driver: RobotsGuardedDriver): Promise<CareersRead> {
  const out: CareersRead = { url: null, roles: [], text: "", error: null, listLinks: [] };
  try {
    const home = await driver.get(websiteUrl);
    if (home.status >= 400) { out.error = `website HTTP ${home.status}`; return out; }
    const anchors = [...home.html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((match) => ({ href: match[1], text: htmlToText(match[2]) }));
    const linked = pickCareersLink(anchors, home.finalUrl);
    for (const url of [...new Set([linked, new URL("/careers", home.finalUrl).href, new URL("/jobs", home.finalUrl).href].filter((value): value is string => Boolean(value) && !isNotReadHost(new URL(value!).hostname)))]) {
      const page = await driver.get(url).catch((error: Error) => { out.error = error.message.slice(0, 120); return null; });
      if (!page) continue;
      if (page.status >= 400 || page.text.length < 80) continue;
      // Many sites answer an unknown address with their home page.
      if (samePageText(home.text, page.text)) continue;
      if (/\b(?:404|page not found|page (?:doesn|does no)t exist)\b/i.test(page.text.slice(0, 600))) continue;
      out.error = null;
      out.url = page.finalUrl;
      out.text = page.text;
      out.roles = rolesFromCareersPage(page.html, page.finalUrl);
      if (!out.roles.length) {
        out.listLinks = openRolesLinks(page.html, page.finalUrl);
        for (const link of out.listLinks) {
          if (registrableDomain(new URL(link).hostname) !== registrableDomain(new URL(page.finalUrl).hostname)) continue;
          const list = await driver.get(link).catch(() => null);
          const roles = list && list.status < 400 ? rolesFromCareersPage(list.html, list.finalUrl) : [];
          if (list && roles.length) { out.url = list.finalUrl; out.text = list.text; out.roles = roles; break; }
        }
      }
      break;
    }
  } catch (error) {
    out.error = (error as Error).message.slice(0, 120);
  }
  return out;
}

/** The part of a careers page that talks about open roles, for the report. */
const excerpt = (text: string) => { const at = text.search(/open (?:roles?|positions?)|current openings|opportunit|we(?:'|’)re hiring|vacanc/i); return text.replace(/\s+/g, " ").slice(Math.max(0, at - 100), Math.max(0, at - 100) + 900); };

const chunks = <T,>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
const baseUrl = (env.OH_SHI_BASE_URL || "").trim().replace(/\/+$/, "");

async function api<T>(pathname: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: `Bearer ${env.OH_SHI_INGEST_TOKEN || ""}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`${pathname} -> HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json() as Promise<T>;
}

/** The marks of the runs before the table raise_checks existed (December 2026). A stored check wins. */
const stateFile = () => path.join(env.RADAR_CACHE_DIR || ".radar-cache", "raise-lookup.json");

/** Open jobs that the site can still take before the cap. */
let jobRoom = Number.POSITIVE_INFINITY;
/** Every raise of the period and the companies on the site, for the count at the end and for doubles of one raise. */
let allRaises: LookupRaise[] = [];
let liveDomains = new Set<string>();

async function readState(): Promise<LookupState> {
  const state = await readFile(stateFile(), "utf8").then((text) => JSON.parse(text) as LookupState, () => ({} as LookupState));
  for (let offset = 0; ; offset += 1_000) {
    const { rows } = await api<{ rows: StoredCheck[] }>(`/api/internal/radar/context?part=raise-checks&limit=1000&offset=${offset}`);
    for (const row of rows) state[row.raiseId] = { at: row.checkedAt, tries: row.tries, outcome: row.outcome, domain: row.domain || undefined, websiteUrl: row.websiteUrl || undefined, jobs: row.jobs };
    if (rows.length < 1_000) return state;
  }
}

async function loadDaily(state: LookupState) {
  if (!baseUrl || !env.OH_SHI_INGEST_TOKEN) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");
  // A run with no search would mark every raise as "no website" for two weeks.
  if (!env.TINYFISH_API_KEY) throw new Error("TINYFISH_API_KEY is not set");
  const raises: LookupRaise[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const page: { data: { raises: LookupRaise[]; next_offset: number | null } } = await api(`/api/v1/raises?days=${Number(env.LOOKUP_DAYS) || 100}&limit=100&offset=${offset}`);
    raises.push(...page.data.raises);
    offset = page.data.next_offset;
    if (offset !== null) await sleep(500);
  }
  const live = new Set<string>();
  let openJobs = 0;
  const counted = new Set<string>();
  for (let offset = 0; ; offset += 1_000) {
    const { rows } = await api<{ rows: Array<{ domain: string; openJobCount: number | null }> }>(`/api/internal/radar/context?part=companies&limit=1000&offset=${offset}`);
    for (const row of rows) { live.add(registrableDomain(row.domain)); openJobs += Number(row.openJobCount) || 0; if (Number(row.openJobCount) > 0) counted.add(registrableDomain(row.domain)); }
    if (rows.length < 1_000) break;
  }
  // A new company has no jobs until the next refresh reads its board: count what earlier runs sent.
  const waiting = Object.values(state).reduce((sum, mark) => sum + ((mark.outcome === "open_jobs" || mark.outcome === "activated") && mark.domain && !counted.has(registrableDomain(mark.domain)) ? mark.jobs || 0 : 0), 0);
  jobRoom = (Number(env.LOOKUP_MAX_OPEN_JOBS) || 25_000) - openJobs - waiting;
  console.log(`open jobs=${openJobs}, waiting for a refresh=${waiting}, room before the cap=${jobRoom}`);
  allRaises = raises;
  liveDomains = live;
  const due = raisesToLookUp(raises, live, state, Number(env.LOOKUP_LIMIT) || 400);
  console.log(`checked in the last 24 hours before this run: ${JSON.stringify(checkedToday(raises, live, state))}`);
  console.log(`raises=${raises.length} companies on the site=${live.size} to look up today=${due.length}`);
  return due;
}

/** Companies on the site with no source of their own yet. Their website is known, so this needs no search. */
async function loadCompanies(state: LookupState) {
  if (!baseUrl || !env.OH_SHI_INGEST_TOKEN) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");
  const companies: Array<{ id: string; name: string; domain: string; openJobCount: number | null }> = [];
  for (let offset = 0; ; offset += 1_000) {
    const { rows } = await api<{ rows: typeof companies }>(`/api/internal/radar/context?part=companies&limit=1000&offset=${offset}`);
    companies.push(...rows);
    if (rows.length < 1_000) break;
  }
  const { data } = await api<{ data: { boards: Array<{ companyId: string; provider: string; enabled: boolean }> } }>("/api/v1/boards");
  jobRoom = (Number(env.LOOKUP_MAX_OPEN_JOBS) || 25_000) - companies.reduce((sum, row) => sum + (Number(row.openJobCount) || 0), 0);
  const due = companiesWithoutOwnBoard(companies, data.boards, state, Number(env.LOOKUP_LIMIT) || 150);
  for (const { id, company_domain } of due) state[id] = { ...(state[id] || { at: "", tries: 0, outcome: "" }), domain: company_domain!, websiteUrl: `https://${company_domain}/` };
  allRaises = due;
  console.log(`companies on the site=${companies.length} to look up today=${due.length} room before the job limit=${jobRoom}`);
  return due;
}

/** Sends proven websites, then boards and careers pages. Returns the site's answer for each domain. */
async function send(findings: LookupFinding[]) {
  const outcomes = new Map<string, string>();
  const records = findings.filter((finding) => !finding.known).map(domainRecord).filter((record) => record !== null);
  const runKey = `raise-lookup:${env.GITHUB_RUN_ID || Date.now()}`;
  for (const [index, group] of chunks(records, 50).entries()) {
    const answer = await api<Record<string, unknown>>("/api/internal/radar/raise-domains", { run_key: `${runKey}:${index}`, records: group });
    console.log(`websites sent: ${JSON.stringify(answer)}`);
  }
  for (const group of chunks(findings.map(boardResult).filter((result) => result !== null), 5)) {
    const answer = await api<{ outcomes: Array<{ domain: string; outcome: string }> }>("/api/internal/discovery/headless-results", { results: group });
    for (const { domain, outcome } of answer.outcomes) outcomes.set(domain, outcome);
    await sleep(1_000);
  }
  return outcomes;
}

async function main() {
  const companies = args.includes("--companies");
  const daily = args.includes("--daily") || companies;
  const ownBoards = flag("own-boards");
  const write = daily && (env.RAISE_LOOKUP_WRITE || "").trim().toLowerCase() === "on";
  const state: LookupState = daily ? await readState() : {};
  let raises: Array<LookupRaise & { set?: string }>;
  if (companies) {
    raises = await loadCompanies(state);
  } else if (daily) {
    raises = await loadDaily(state);
  } else if (ownBoards) {
    const companies = JSON.parse(await readFile(ownBoards, "utf8")) as Array<{ name: string; domain: string; websiteUrl: string }>;
    raises = companies.map(({ name, domain, websiteUrl }) => {
      state[domain] = { at: "", tries: 0, outcome: "", domain, websiteUrl };
      return { id: domain, company_name: name, company_domain: domain, round_type: "unknown", amount_usd: null, announced_on: "", source_kind: "news", evidence: [] };
    });
  } else {
    const file = flag("sample");
    if (!file) throw new Error("Pass --daily, --own-boards <file.json> or --sample <file.json>.");
    const sample = JSON.parse(await readFile(file, "utf8")) as Record<string, LookupRaise[]>;
    raises = (flag("set") || "A").split(",").flatMap((name) => (sample[name.trim()] || []).map((raise) => ({ ...raise, set: name.trim() })));
  }
  const findings: LookupFinding[] = [];
  const facts = new Map<string, Omit<CheckFacts, "held" | "sent" | "found" | "needsPerson">>();
  /** A raise with no answer from search is not "no website": it is a failed check, so the next run takes it. */
  const failedSearch = new Set<string>();
  const deadline = Date.now() + (Number(env.LOOKUP_DEADLINE_MIN) || 40) * 60_000;
  const { adapters, close } = nodeAdapters(env, NOT_READ_CHROME_ARGS);
  const free = adapters.filter((adapter) => adapter.tier === "free" && adapter.id !== "yc-jobs");
  const context = { ...makeContext(), fetcher: allowedFetch };
  const inner = new PlaywrightDriver({ channel: env.HEADLESS_CHANNEL || "chrome", executablePath: env.HEADLESS_EXECUTABLE || undefined, args: NOT_READ_CHROME_ARGS });
  const driver = new RobotsGuardedDriver(inner, { fetcher: allowedFetch });
  const fetcher = pacedFetcher(allowedFetch, { perHostMs: 800, timeoutMs: 15_000 });
  const rows: Array<Record<string, unknown>> = [];
  const tally = { raises: 0, site: 0, careers: 0, board: 0, pageRoles: 0, publishable: 0, unreadCareers: 0 };
  const finish = () => {
    writeReport("artifacts/raise-lookup/report.json", JSON.stringify(rows, null, 1));
    summary(`raise lookup: ${JSON.stringify(tally)} searchErrors=${JSON.stringify(Object.fromEntries(searchErrors))}`);
  };
  await pool(raises, Number(env.LOOKUP_CONCURRENCY) || 6, async (raise) => {
    if (Date.now() > deadline) return;
    const known = daily || ownBoards ? knownSite(raise, state[raise.id]) : null;
    const contact = known ? null : await contactFor(raise).catch(() => null);
    const raiseFacts: RaiseFacts = { companyName: raise.company_name, evidence: raise.evidence, sourceKind: raise.source_kind, roundType: raise.round_type, amountUsd: raise.amount_usd, announcedOn: raise.announced_on, storedDomain: raise.company_domain, contact };
    const hits: SearchHit[] = [];
    const site: SiteOutcome = known ? { ...known, proofs: [], reason: "accepted", candidates: [], searches: 0 } : await findCompanySite(raiseFacts, { fetcher, render: (url) => driver.get(url), search: async (query) => { const found = await search(query); if (!found) failedSearch.add(raise.id); hits.push(...(found || [])); return found || []; } });
    let result: ResolveResult | null = null;
    let careers: CareersRead | null = null;
    let refusedBoard: string | undefined;
    if (site.domain && site.websiteUrl) {
      result = await resolveCompany({ name: raise.company_name, domain: site.domain, websiteUrl: site.websiteUrl }, free, context, "first");
      if (result.board && !(await boardFits(raise.company_name, site.domain, result.foundBy === "ats-slug", result.board, fetcher).catch(() => false))) {
        refusedBoard = `${result.board.provider}:${result.board.boardId}`;
        result.board = null;
      }
      if (!result.board && !result.structuredUrl) careers = await readCareers(site.websiteUrl, driver);
      if (careers?.roles.length) result.board = await boardFromJobIds(raise.company_name, site.domain, careers.roles, fetcher);
    }
    // The Worker publishes a page only when it can read it without a browser: use the same reader here.
    let publishable: string[] | undefined;
    if (!result?.board && careers?.url && careers.roles.length) {
      publishable = await fetchCanonicalBoard("structured", careers.url, fetcher).then((board) => board.jobs.map((job) => `${job.title} | ${job.location}`), (error: Error) => [`error: ${error.message.slice(0, 120)}`]);
    }
    const boardTitles = ownBoards && result?.board
      ? await fetchCanonicalBoard(result.board.provider, result.board.boardId, fetcher).then((board) => board.jobs.map((job) => `${job.title} | ${job.location}`), () => undefined) : undefined;
    const pageRoles = Boolean(publishable?.length && !publishable[0].startsWith("error:"));
    tally.raises += 1;
    if (pageRoles) tally.publishable += 1;
    if (site.domain) tally.site += 1;
    if (result?.board) tally.board += 1;
    if (result?.board || result?.structuredUrl || careers?.url) tally.careers += 1;
    if (careers?.roles.length) tally.pageRoles += 1;
    if (careers?.url && !careers.roles.length) tally.unreadCareers += 1;
    findings.push({ known: Boolean(known), raise, domain: site.domain, websiteUrl: site.websiteUrl, boardUrl: result?.board?.careersUrl || null, pageUrl: result?.structuredUrl || (pageRoles ? careers?.url || null : null), jobs: result?.board?.jobs || publishable?.length || 0 });
    facts.set(raise.id, {
      domain: site.domain, searchFailed: failedSearch.has(raise.id), careersUrl: result?.board?.careersUrl || result?.structuredUrl || careers?.url || null,
      rolesSeen: careers?.roles.length || 0, saysItHires: saysItHires(careers?.text || ""), careersError: careers?.error || null, boardNotes: result?.runs.map((run) => `${run.adapter}: ${run.error || run.note || "-"}`).join("; ") || "",
    });
    const row = {
      set: raise.set,
      company: raise.company_name, stored: raise.company_domain, filing: Boolean(contact), site: site.domain, reason: site.reason, proofs: site.proofs,
      candidates: site.candidates.map((item) => `${item.domain}[${item.from}] ${item.reject || item.proofs.join("+") || "no proof"} "${item.title.slice(0, 70)}"`),
      board: result?.board ? `${result.board.provider}:${result.board.boardId} (${result.board.jobs}) by ${result.foundBy}` : result?.structuredUrl || null,
      refusedBoard, boardTitles,
      boardNotes: result && !result.board ? result.runs.map((run) => `${run.adapter}: ${run.error || run.note || "-"}`).join("; ").slice(0, 300) : undefined,
      searches: site.searches, careersUrl: careers?.url, roles: careers?.roles.map((role) => `${role.title} -> ${role.applyUrl}`), publishable, careersText: careers?.url && !careers.roles.length ? excerpt(careers.text) : undefined, careersError: careers?.error || undefined, listLinks: careers?.listLinks.length ? careers.listLinks : undefined,
      hits: hits.slice(0, 40).map((hit) => `${hit.url.slice(0, 90)} | ${hit.title.slice(0, 80)}`).slice(0, 8),
    };
    rows.push(row);
    console.log(`ROW ${JSON.stringify(row)}`);
  });
  await Promise.race([Promise.all([close(), driver.close()]), sleep(10_000)]);
  if (daily) {
    for (const finding of findings) {
      if (storedSiteDiffers(finding)) console.log(`CHECK ${finding.raise.company_name}: the raise has ${finding.raise.company_domain}, the proof points to ${finding.domain}`);
    }
    if (write) {
      // Stop at the job cap. A company left out keeps no mark, so a later run takes it.
      const sent = withinJobRoom(findings, jobRoom);
      if (sent.length < findings.length) console.log(`::warning title=Raise lookup::${findings.length - sent.length} companies not sent: the open job cap is reached`);
      const outcomes = await send(sent);
      const sentIds = new Set(sent.map(({ raise }) => raise.id));
      const counts: Record<string, number> = {};
      const checks: RaiseCheck[] = [];
      // Saved only after the site has the results, so a failed run is done again.
      for (const finding of findings) {
        const { raise, domain, websiteUrl, jobs } = finding;
        const seen = facts.get(raise.id)!;
        const found = Boolean(boardResult(finding));
        const needsPerson = !found && Boolean(finding.boardUrl || finding.pageUrl);
        const { outcome, detail } = checkOutcome({ ...seen, held: !sentIds.has(raise.id), found, needsPerson, sent: domain ? outcomes.get(domain) || null : null });
        counts[outcome] = (counts[outcome] || 0) + 1;
        const checkedAt = new Date().toISOString();
        for (const double of allRaises.filter((item) => raiseKey(item) === raiseKey(raise))) {
          checks.push({ raiseId: double.id, checkedAt, outcome, domain, websiteUrl, careersUrl: seen.careersUrl, jobs: jobs || 0, detail });
          state[double.id] = { at: checkedAt, tries: (state[double.id]?.tries || 0) + 1, outcome };
        }
      }
      for (const group of chunks(checks, MAX_CHECKS)) await api("/api/internal/radar/raise-checks", { checks: group });
      summary(`raise checks saved: ${JSON.stringify(counts)}`);
      if (companies) { finish(); return; }
      const { recent, checked } = checkedToday(allRaises, liveDomains, state);
      summary(`raises of the last 30 days: ${recent}, checked in the last 24 hours: ${checked} (${Math.round((checked / Math.max(1, recent)) * 100)}%)`);
      if (checked < recent * 0.8) {
        console.log("::error title=Raise lookup::Less than 80% of the raises of the last 30 days have a check from the last 24 hours.");
        process.exitCode = 1;
      }
    } else {
      console.log(`dry run (RAISE_LOOKUP_WRITE is not "on"): would send ${findings.filter((item) => domainRecord(item)).length} websites and ${findings.filter((item) => boardResult(item)).length} boards or careers pages`);
    }
  }
  finish();
}

main().then(() => process.exit(), (error) => { console.error(error); process.exit(1); });
