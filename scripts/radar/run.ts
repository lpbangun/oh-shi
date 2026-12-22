/**
 * Scheduled radar runner. Runs in GitHub Actions (free on this public repo) or
 * on any box with Node 22. Fetches sources, classifies with the LLM layer,
 * and writes batches to the app's protected /api/internal/radar routes.
 *
 * Usage: tsx scripts/radar/run.ts <job> [--max-calls=N] [--dry-run]
 * Jobs: profiles | form-d | news | resolve-domains | x | linkedin | headcount | trackers | free-check | all-free
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN (required; OHSHI_BASE_URL / INGEST_TOKEN also accepted)
 *      TREG_TOKEN, TREG_MONTHLY_CAP_USD (x, linkedin, headcount)
 *      AVIATO_CONFIRM=on (optional, off by default), AVIATO_MAX_PER_RUN (default 10): confirm new raises with aviato.companies.funding_rounds, $0.01 each
 *      HEADCOUNT_PROVIDER=blitz (optional, default scrapecreators): blitzapi.companies.enrich, $0.001 per hit
 *      RADAR_NEWS_FEEDS (comma-separated RSS URLs, replaces the default list), RADAR_NEWS_MAX_LLM (LLM headline calls per run, default 120)
 *      LLM_API_KEY, LLM_BASE_URL, LLM_MODEL_FAST, LLM_MODEL_SMART, LLM_MONTHLY_BUDGET_USD
 *      SEC_USER_AGENT (form-d; SEC asks for a contact in the User-Agent)
 *      RADAR_CACHE_DIR (LLM cache file, persisted by actions/cache)
 *      free-check: FREE_CHECK_DRIVER=fetch|playwright|camofox, FREE_CHECK_MAX_RAISES (60), FREE_CHECK_MAX_HEADCOUNT (40),
 *        FREE_MIN_RELIABILITY (0.5), CAMOFOX_URL, CAMOFOX_API_KEY. Paid fallback only when AVIATO_CONFIRM=on / HEADCOUNT_PROVIDER=blitz.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { llmConfigFromEnv, type LlmCache, type LlmDeps } from "../../lib/radar/llm";
import { memorySpendLedger, summarizeSpend, type SpendLedger } from "../../lib/radar/spend";
import { tregCall, tregConfigFromEnv, TregBudgetExceeded, type TregDeps } from "../../lib/radar/treg";
import { normalizeCompanyName, type RaiseRecord } from "../../lib/radar/raises";
import { eftsFormDUrl, formDToRaise, likelyStartupName, parseDailyFormIndex, parseEftsFormD, parseFormD, primaryDocUrl, type FormDIndexEntry } from "../../lib/radar/form-d";
import { X_KEYWORD_QUERIES, classifyPosts, domainFromUrl, domainMatchesCompany, handleBatchQueries, outsideUsCanada, jobLinks, parseGetXApiSearch, raiseFromPost, type XPost } from "../../lib/radar/x-signals";
import { confirmEmployer, headcountProviderFromEnv, isUsCanadaLocation, parseBlitzCompany, parseLinkedInJobs, parseScrapeCreatorsCompany, postingsForCompany, socialProfilesFromHtml } from "../../lib/radar/linkedin";
import { classifyTitles } from "../../lib/radar/roles";
import { checkHealth, renderReport, type AuditLine, type RunCounters } from "../../lib/radar/health";
import { newCompanyFlags, verifyRaises, type RaiseCandidate } from "../../lib/radar/verify";
import { articleText, extractRoundupDeals, isRoundup, roundupCoverage } from "../../lib/radar/coverage";
import { homepageNamesCompany, oldPostingSample, postingStillLive, providerFailureRates, raisedWithoutBoard, staleRaiseProblem } from "../../lib/radar/blindspots";
import type { LinkedInRepostRow } from "../../lib/radar/reposts";
import { computeTrackers, type ContextCompany, type ContextJob, type ContextRaise } from "../../lib/radar/compute-trackers";
import { dedupeItems, finsmesItemsFromMarkdown, headlineToRaise, newsFeedsFromEnv, rssItems, type RssItem } from "../../lib/radar/news";
import { aviatoConfigFromEnv, confirmRaises, type StoredRaiseRef } from "../../lib/radar/aviato";
import { createDriver } from "../../lib/radar/free-check/driver";
import { freeCheckConfigFromEnv, runFreeCheck, type CheckCompany, type PaidRoutes, type StoredRaise } from "../../lib/radar/free-check/run";
import { renderFreeCheckReport } from "../../lib/radar/free-check/report";
import type { LedgerRow } from "../../lib/radar/free-check/ledger";
import { pacedFetcher, raisesNeedingDomain, resolveRaiseDomain } from "../../lib/radar/domain-resolve";

type Company = ContextCompany & { careersUrl: string; xHandle: string | null; linkedinUrl: string | null; profileCheckedAt: string | null };

const env = process.env;
const args = process.argv.slice(2);
const job = args.find((arg) => !arg.startsWith("--")) || "";
const flag = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
// --probe: hit the live sources without the app's radar routes (works before
// deploy). Companies come from the public API, nothing is written, results are
// printed with samples. Implies --dry-run.
const probe = args.includes("--probe") || job === "probe";
const dryRun = args.includes("--dry-run") || probe;
const maxCalls = Number(flag("max-calls")) || 0;
const runKey = `radar:${job}:${new Date().toISOString().replace(/[:.]/g, "-")}`;
const now = new Date();
// Every run keeps its decisions and counters; the health check and run-page
// report come from them (see lib/radar/health.ts).
const audit: AuditLine[] = [];
const note = (task: AuditLine["task"], positive: boolean, line: string) => {
  if (audit.length < 5_000) audit.push({ task, positive, text: line.replace(/\s+/g, " ").slice(0, 300) });
};
const counters: RunCounters = { llmConfigured: false, llmCalls: 0, llmErrors: {}, sources: {}, raisesShown: [], raisesRejected: [], weakLeads: [], strongLeads: [], newCompanies: [], domainsRejected: [], located: [] };
const keptRaises: RaiseRecord[] = [];

/** Strict second check on every raise before it is stored (mistake #1: a wrong raise). */
async function checkedRaises(all: RaiseCandidate[], llm: LlmDeps) {
  const describe = (raise: RaiseRecord) => `${raise.companyName} | ${raise.roundType} | ${raise.amountUsd ? `$${(raise.amountUsd / 1e6).toFixed(1)}M` : "amount ?"} | ${raise.sourceKind} | ${raise.evidenceUrl}`;
  // Old rounds dressed as new are rejected on dates alone, before the LLM.
  const candidates = all.filter((candidate) => {
    const problem = staleRaiseProblem(candidate.raise, now, candidate.firstSale);
    if (problem) counters.raisesRejected!.push(`${describe(candidate.raise)} :: ${problem}`);
    return !problem;
  });
  const verdicts = await verifyRaises(candidates, llm);
  const ok: RaiseRecord[] = [];
  for (const [candidate, verdict] of verdicts) {
    const label = describe(candidate.raise);
    if (verdict.ok) {
      ok.push(candidate.raise);
      counters.raisesShown!.push(`${label}${verdict.checked ? "" : " (unchecked: no LLM)"}`);
    } else {
      counters.raisesRejected!.push(`${label} :: ${verdict.problem}`);
    }
  }
  keptRaises.push(...ok);
  return ok;
}

let tregFactory: (() => TregDeps) | null = null;

/** Optional paid confirmation of the new raises a free source just found. Off unless AVIATO_CONFIRM=on. */
async function aviatoStep(raises: RaiseRecord[]) {
  const config = aviatoConfigFromEnv(env);
  if (!config.enabled || !raises.length) return;
  if (!tregFactory) { console.warn("AVIATO_CONFIRM=on but TREG_TOKEN is not set: skipping confirmation"); return; }
  const total = counters.aviato ||= { enabled: true, eligible: 0, checked: 0, confirmed: 0, conflicting: 0, notFound: 0, corrected: [], skippedByCap: 0, errors: 0 };
  const stored = await context<StoredRaiseRef>("raises");
  const report = await confirmRaises(raises, stored, { ...config, maxPerRun: Math.max(0, config.maxPerRun - total.checked) }, tregFactory, now);
  for (const key of ["eligible", "checked", "confirmed", "conflicting", "notFound", "skippedByCap", "errors"] as const) total[key] += report[key];
  total.corrected.push(...report.corrected);
}

function required(name: string) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const baseUrl = () => (env.OHSHI_BASE_URL?.trim() || required("OH_SHI_BASE_URL")).replace(/\/+$/, "");
const ingestToken = () => env.INGEST_TOKEN?.trim() || required("OH_SHI_INGEST_TOKEN");

async function api<T>(pathname: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl()}${pathname}`, {
    ...init,
    headers: { Authorization: `Bearer ${ingestToken()}`, "Content-Type": "application/json", ...(init?.headers || {}) },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${pathname} -> HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json() as Promise<T>;
}

async function context<T>(part: string): Promise<T[]> {
  if (probe) return part === "companies" ? await publicCompanies() as T[] : [];
  const rows: T[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: { rows: T[]; next_offset: number | null } = await api(`/api/internal/radar/context?part=${part}&offset=${offset}`);
    rows.push(...page.rows);
    offset = page.next_offset;
  }
  return rows;
}

async function publicCompanies(): Promise<Company[]> {
  const response = await fetch(`${baseUrl()}/api/v1/companies`, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`/api/v1/companies -> HTTP ${response.status}`);
  const payload = await response.json() as { data: Array<Record<string, unknown>> };
  return payload.data.map((item) => ({
    id: String(item.id), name: String(item.name), domain: String(item.domain), description: String(item.description || ""),
    industry: String(item.industry || ""), sector: String(item.sector || ""), stage: String(item.stage || ""),
    latestFundingLabel: String(item.latestFundingLabel || ""),
    latestFundingDate: (item.latestFundingDate as string | null) || null,
    openJobCount: Number(item.openJobCount) || 0, careersUrl: String(item.careersUrl || ""),
    xHandle: null, linkedinUrl: null, profileCheckedAt: null,
  }));
}

async function write(kind: string, records: unknown[]) {
  if (!records.length) return 0;
  if (dryRun) {
    console.log(`[dry-run] would write ${records.length} ${kind}; samples:\n${JSON.stringify(records.slice(0, 3), null, 1).slice(0, 2500)}`);
    return records.length;
  }
  let stored = 0;
  for (let index = 0; index < records.length; index += 400) {
    const result: { stored: number } = await api("/api/internal/radar/import", {
      method: "POST",
      body: JSON.stringify({ kind, run_key: runKey, records: records.slice(index, index + 400) }),
    });
    stored += result.stored;
  }
  return stored;
}

// --------------------------------------------------------------- spend + cache

/** Month-to-date spend on the paid page reader, shared with the job-board finder (one $0.50 cap). */
let pageReaderSpent = Number.POSITIVE_INFINITY;
const PAGE_READER = "branddev.web.scrape";

async function openingLedger(): Promise<SpendLedger & { entries: ReturnType<typeof memorySpendLedger>["entries"] }> {
  if (probe) return memorySpendLedger();
  try {
    const spend: { totals: { llm: number; treg: number }; byProvider?: Array<{ provider: string; usd: number }> } = await api("/api/internal/radar/context?part=spend");
    pageReaderSpent = (spend.byProvider || []).filter((row) => row.provider === PAGE_READER).reduce((sum, row) => sum + row.usd, 0);
    return memorySpendLedger(spend.totals);
  } catch (error) {
    // Unknown month-to-date spend: assume the cap is reached rather than overspend.
    console.warn(`spend lookup failed, paid calls disabled this run: ${(error as Error).message}`);
    return memorySpendLedger({ llm: Number.POSITIVE_INFINITY, treg: Number.POSITIVE_INFINITY });
  }
}

async function fileCache(): Promise<LlmCache & { save(): Promise<void> }> {
  const dir = env.RADAR_CACHE_DIR || ".radar-cache";
  const file = path.join(dir, "llm-cache.json");
  let entries: Record<string, string> = {};
  try { entries = JSON.parse(await readFile(file, "utf8")); } catch { /* first run */ }
  return {
    async get(key) { return entries[key] ?? null; },
    async set(key, _task, _model, value) { entries[key] = value; },
    async save() {
      await mkdir(dir, { recursive: true });
      await writeFile(file, JSON.stringify(entries));
    },
  };
}

// -------------------------------------------------------------- public fetches

const UA = "OH-SHI/1.0 radar (https://ohshi.work/about)";

async function getText(url: string, userAgent = UA) {
  const response = await fetch(url, { headers: { "User-Agent": userAgent, Accept: "text/html,application/xml,text/plain,*/*" }, signal: AbortSignal.timeout(20_000), redirect: "follow" });
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240); } catch { /* released */ }
    throw new Error(`HTTP ${response.status} ${url}${detail ? ` :: ${detail}` : ""}`);
  }
  return (await response.text()).slice(0, 3_000_000);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function companiesByName(companies: Company[]) {
  const map = new Map<string, Company>();
  for (const company of companies) {
    const key = normalizeCompanyName(company.name);
    if (key && !map.has(key)) map.set(key, company);
  }
  return map;
}

// ------------------------------------------------------------------------ jobs

async function runProfiles(companies: Company[]) {
  const stale = companies.filter((company) => !company.profileCheckedAt ||
    now.getTime() - Date.parse(company.profileCheckedAt) > 60 * 86_400_000).slice(0, maxCalls || 300);
  const rows: Array<{ companyDomain: string; xHandle: string | null; linkedinUrl: string | null }> = [];
  for (const company of stale) {
    try {
      const html = await getText(`https://${company.domain}/`);
      rows.push({ companyDomain: company.domain, ...socialProfilesFromHtml(html) });
    } catch {
      rows.push({ companyDomain: company.domain, xHandle: null, linkedinUrl: null });
    }
  }
  return { checked: stale.length, found_x: rows.filter((row) => row.xHandle).length, found_linkedin: rows.filter((row) => row.linkedinUrl).length, stored: await write("profiles", rows) };
}

async function runFormD(companies: Company[], llm: LlmDeps) {
  const userAgent = required("SEC_USER_AGENT").replace(/^["']|["']$/g, "");
  // Shape only, never the value: SEC wants "Name contact@email".
  console.log(`sec ua: ${userAgent.length} chars, ${userAgent.split(/\s+/).length} words, email=${/\S+@\S+\.\S+/.test(userAgent)}, quotes_stripped=${userAgent !== required("SEC_USER_AGENT")}, source=${env.SEC_UA_SOURCE || "?"}`);
  const byName = companiesByName(companies);
  const raises: RaiseRecord[] = [];
  const days = Number(flag("days")) || (probe ? 1 : 3);
  const limit = probe ? 40 : (maxCalls || 400);
  let filings = 0;
  let listedVia = "daily-index";
  const entries: FormDIndexEntry[] = [];
  for (let back = 1; back <= days + 2; back += 1) {
    const day = new Date(now.getTime() - back * 86_400_000);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    const stamp = day.toISOString().slice(0, 10).replaceAll("-", "");
    const quarter = Math.floor(day.getUTCMonth() / 3) + 1;
    try {
      const index = await getText(`https://www.sec.gov/Archives/edgar/daily-index/${day.getUTCFullYear()}/QTR${quarter}/form.${stamp}.idx`, userAgent);
      entries.push(...parseDailyFormIndex(index).filter((item) => item.formType === "D"));
    } catch (error) {
      console.warn(`form-d index ${stamp}: ${(error as Error).message.slice(0, 160)}`); // holiday, not yet published, or refused
    }
  }
  if (!entries.length) {
    // The daily index files can be refused (S3 AccessDenied); EDGAR search lists the same filings.
    listedVia = "efts";
    const start = new Date(now.getTime() - (days + 2) * 86_400_000).toISOString().slice(0, 10);
    const end = now.toISOString().slice(0, 10);
    for (let from = 0; entries.length < limit && from < 2_000; from += 100) {
      try {
        const page = parseEftsFormD(JSON.parse(await getText(eftsFormDUrl(start, end, from), userAgent)));
        entries.push(...page.entries.filter((item) => item.formType === "D" && likelyStartupName(item.companyName)));
        if (from === 0) console.log(`form-d efts: ${page.total} filings ${start}..${end}`);
        if (!page.entries.length || from + 100 >= page.total) break;
      } catch (error) {
        console.warn(`form-d efts: ${(error as Error).message.slice(0, 200)}`);
        break;
      }
      await sleep(150);
    }
  }
  let firstError = "";
  const formDEvidence = new Map<RaiseRecord, string>();
  const formDFirstSale = new Map<RaiseRecord, string | null>();
  for (const entry of entries.slice(0, limit)) {
    const url = primaryDocUrl(entry);
    if (!url) continue;
    await sleep(150); // well under SEC's 10 requests/second
    try {
      const filing = parseFormD(await getText(url, userAgent));
      filings += 1;
      const raise = formDToRaise(filing, { filedOn: entry.filedOn, url, currentYear: now.getUTCFullYear() });
      note("form_d", Boolean(raise), `FORMD ${raise ? "KEEP" : "drop"} ${filing.companyName} | ${filing.industryGroup} | ${filing.state}${raise ? ` => ${raise.roundType} $${raise.amountUsd}` : ""}`);
      if (!raise) continue;
      raise.companyDomain = byName.get(normalizeCompanyName(raise.companyName))?.domain || null;
      raises.push(raise);
      formDFirstSale.set(raise, filing.dateOfFirstSale);
      formDEvidence.set(raise, `SEC Form D: ${filing.companyName}, ${filing.entityType || "entity ?"}, industry ${filing.industryGroup}, state ${filing.state}, incorporated ${filing.yearOfInc ?? "?"}, equity sold $${filing.totalAmountSold}`);
    } catch (error) {
      firstError ||= (error as Error).message.slice(0, 200); // one bad filing never stops the run
    }
  }
  if (firstError) console.warn(`form-d first filing error: ${firstError}`);
  const verified = await checkedRaises(raises.map((raise) => ({ raise, evidence: formDEvidence.get(raise) || raise.companyName, firstSale: formDFirstSale.get(raise) })), llm);
  counters.sources["form-d"] = { seen: entries.length, kept: verified.length, ...(!entries.length && !filings ? { error: "no Form D filings listed (daily index and EDGAR search both failed or empty)" } : {}) };
  counters.formDMatched = verified.filter((raise) => raise.companyDomain).length;
  await aviatoStep(verified);
  return { listed_via: listedVia, listed: entries.length, filings, raises: verified.length, rejected: raises.length - verified.length, matched: counters.formDMatched, stored: await write("raises", verified) };
}

/**
 * Paid fallback for the FinSMEs list (blocked from datacenter IPs): one
 * Context.dev page read through Treg, only with RADAR_PAGE_READER=1, and only
 * while the page reader's monthly cap (SOURCE_PAGE_READER_MONTHLY_USD, default
 * $0.50, shared with the job-board finder) has room.
 */
async function finsmesByPageReader(feedName: string): Promise<RssItem[]> {
  if (feedName !== "FinSMEs" || env.RADAR_PAGE_READER !== "1" || !tregFactory || dryRun) return [];
  const cap = Number(env.SOURCE_PAGE_READER_MONTHLY_USD) || 0.5;
  const deps = tregFactory();
  const thisRun = deps.ledger && "entries" in deps.ledger
    ? (deps.ledger as unknown as { entries: Array<{ provider: string; usd: number }> }).entries.filter((entry) => entry.provider === PAGE_READER).reduce((sum, entry) => sum + entry.usd, 0)
    : 0;
  if (pageReaderSpent + thisRun + 0.0026 > cap) {
    console.warn(`page reader: monthly cap $${cap} reached (spent $${(pageReaderSpent + thisRun).toFixed(4)}), FinSMEs skipped`);
    return [];
  }
  try {
    const { data, costUsd } = await tregCall<{ markdown?: { data?: string } | string }>(PAGE_READER, {
      method: "POST", body: { url: "https://www.finsmes.com/", formats: { markdown: true } },
    }, deps);
    const markdown = typeof data.markdown === "string" ? data.markdown : data.markdown?.data || "";
    const items = finsmesItemsFromMarkdown(markdown);
    console.log(`page reader: FinSMEs home page, ${items.length} items, $${costUsd.toFixed(4)}`);
    return items;
  } catch (error) {
    console.warn(`page reader: FinSMEs failed: ${(error as Error).message}`);
    return [];
  }
}

async function runNews(companies: Company[], llm: LlmDeps) {
  const byName = companiesByName(companies);
  const feeds = newsFeedsFromEnv(env.RADAR_NEWS_FEEDS);
  const llmCap = env.RADAR_NEWS_MAX_LLM && Number(env.RADAR_NEWS_MAX_LLM) >= 0 ? Number(env.RADAR_NEWS_MAX_LLM) : 120;
  const rulesOnly: LlmDeps = { ...llm, config: null };
  const raises: RaiseRecord[] = [];
  let headlines = 0;
  let llmUsed = 0;
  let llmCapped = 0;
  const newsEvidence = new Map<RaiseRecord, string>();
  const feedItems: RssItem[] = [];
  const via = { llm: 0, rules: 0 };
  const seenStories = new Set<string>();
  const feedReports: NonNullable<RunCounters["newsFeeds"]> = [];
  counters.newsFeeds = feedReports;
  for (const feed of feeds) {
    const feedReport: (typeof feedReports)[number] = { name: feed.name, seen: 0, passedPrefilter: 0 };
    feedReports.push(feedReport);
    let items: RssItem[] = [];
    // One broken feed is a warning (see checkHealth), never a stop.
    try { items = rssItems(await getText(feed.url)); } catch (error) {
      feedReport.error = (error as Error).message.slice(0, 200);
      console.warn(`feed failed ${feed.name}: ${feedReport.error}`);
      items = await finsmesByPageReader(feed.name);
      if (!items.length) continue;
      feedReport.error = `${feedReport.error} (read by paid page reader: ${items.length} items)`;
    }
    feedReport.seen = items.length;
    feedItems.push(...items);
    for (const item of dedupeItems(items, seenStories)) {
      headlines += 1;
      // Past the per-run cap, headlines are judged by rules only (no LLM call).
      const capped = llmUsed >= llmCap;
      const result = await headlineToRaise(item, feed.url, capped ? rulesOnly : llm, now);
      if (result.prefiltered) { note("news", false, `NEWS skip [prefilter] ${item.title}`); continue; }
      feedReport.passedPrefilter += 1;
      if (llm.config) { if (capped) llmCapped += 1; else llmUsed += 1; }
      note("news", Boolean(result.raise), `NEWS ${result.raise ? "RAISE" : result.outside ? `non-US/CA(${result.outside})` : "skip "} [${result.via}] ${item.title}${result.raise ? ` => ${result.raise.companyName} | ${result.raise.roundType} | $${result.raise.amountUsd}` : ""}`);
      if (!result.raise) continue;
      via[result.via] += 1;
      result.raise.companyDomain = byName.get(normalizeCompanyName(result.raise.companyName))?.domain || null;
      raises.push(result.raise);
      newsEvidence.set(result.raise, `${item.title}. ${item.description}`);
    }
  }
  counters.newsLlmCapped = llmCapped;
  const allFailed = feedReports.every((feed) => feed.error);
  // Recall check against roundups ("The Week's 10 Biggest Funding Rounds").
  const roundups = feedItems.filter((item) => isRoundup(item.title));
  if (roundups.length && llm.config) {
    const knownNames = [...(await context<{ companyName: string }>("raises")).map((row) => row.companyName), ...keptRaises.map((raise) => raise.companyName), ...raises.map((raise) => raise.companyName)];
    counters.coverage = { roundups: 0, total: 0, caught: [], missed: [] };
    for (const roundup of roundups) {
      let deals;
      try { deals = await extractRoundupDeals(articleText(await getText(roundup.link)), llm); } catch (error) { console.warn(`roundup ${roundup.link}: ${(error as Error).message}`); continue; }
      if (!deals) continue;
      const result = roundupCoverage(deals, knownNames);
      counters.coverage.roundups += 1;
      counters.coverage.total += result.total;
      counters.coverage.caught.push(...result.caught.map((deal) => `${deal.company} (${deal.line})`));
      counters.coverage.missed.push(...result.missed.map((deal) => `${deal.company} (${deal.line})`));
      for (const deal of result.missed) {
        const raise: RaiseRecord = {
          companyName: deal.company, companyDomain: byName.get(normalizeCompanyName(deal.company))?.domain || null,
          roundType: deal.round, roundInferred: deal.round === "unknown", amountUsd: deal.amountUsd,
          announcedOn: (Number.isFinite(Date.parse(roundup.pubDate)) ? new Date(Date.parse(roundup.pubDate)) : now).toISOString().slice(0, 10),
          sourceKind: "news", sourceUrl: roundup.link, evidenceUrl: roundup.link, investors: [], industry: null, region: null,
          country: deal.country === "US" || deal.country === "CA" ? deal.country : null, confidence: 65,
        };
        raises.push(raise);
        newsEvidence.set(raise, `Weekly funding roundup "${roundup.title}": ${deal.line}`);
      }
    }
  }
  const verified = await checkedRaises(raises.map((raise) => ({ raise, evidence: newsEvidence.get(raise) || raise.companyName })), llm);
  counters.sources.news = { seen: headlines, kept: verified.length, ...(allFailed ? { error: `all ${feeds.length} news feeds failed` } : {}) };
  await aviatoStep(verified);
  return { feeds: feedReports, headlines, llm_headline_calls: llmUsed, llm_capped: llmCapped, raises: verified.length, rejected: raises.length - verified.length, decided_by: via, stored: await write("raises", verified) };
}

async function runX(companies: Company[], llm: LlmDeps, treg: TregDeps) {
  const since = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const handleToDomain = new Map(companies.filter((company) => company.xHandle).map((company) => [company.xHandle!.toLowerCase(), company.domain]));
  const queries = [...X_KEYWORD_QUERIES.map((query) => `${query} since:${since}`), ...handleBatchQueries([...handleToDomain.keys()], since)];
  const budget = maxCalls || 120;
  const posts = new Map<string, XPost>();
  let calls = 0;
  let failures = 0;
  for (const query of queries) {
    if (calls >= budget || failures >= 5) break;
    calls += 1;
    try {
      const { data } = await tregCall("getxapi.x.search.posts", { method: "GET", query: { q: query, product: "Latest" } }, treg);
      failures = 0;
      for (const post of parseGetXApiSearch(data).posts) posts.set(post.id, post);
    } catch (error) {
      if (error instanceof TregBudgetExceeded) break;
      failures += 1;
      console.warn(`x query failed: ${(error as Error).message}`);
    }
  }
  const labels = await classifyPosts([...posts.values()], llm, { recallSample: 20 });
  const rows = [...posts.values()].map((post) => {
    const label = labels.get(post.id)!;
    const known = handleToDomain.get(post.authorHandle.toLowerCase());
    const guessed = known ? null : domainMatchesCompany(domainFromUrl(post.authorWebsite), label.companyName);
    return { post, label, companyDomain: known || guessed, guessedDomain: Boolean(guessed), jobLinks: jobLinks(post) };
  });
  // A guessed domain must name the company on its homepage (free fetch).
  for (const row of rows.filter((item) => item.guessedDomain && item.label.kind !== "other")) {
    try {
      if (!homepageNamesCompany(await getText(`https://${row.companyDomain}/`), row.label.companyName || row.post.authorName)) {
        counters.domainsRejected!.push(`${row.companyDomain} for ${row.label.companyName || row.post.authorName} (@${row.post.authorHandle})`);
        row.companyDomain = null;
      }
    } catch {
      counters.domainsRejected!.push(`${row.companyDomain} for ${row.label.companyName || row.post.authorName}: homepage unreachable`);
      row.companyDomain = null;
    }
  }
  for (const row of rows) {
    if (!row.post.isReply) note("x", row.label.kind !== "other" && !outsideUsCanada(row.label.country), `X ${row.label.kind.padEnd(6)} [${row.label.classifier}${row.label.country ? ` ${row.label.country}` : ""}]${row.label.companyName ? ` {${row.label.companyName}}` : ""} @${row.post.authorHandle}: ${row.post.text}`);
  }
  // US/Canada focus: drop signals the model places elsewhere. Weak hiring
  // leads (mistake #2: operators or recruiters posting for others, vague
  // "DM me" posts) are held back and listed for review instead of shown.
  const located = rows.filter((row) => row.label.kind !== "other" && !outsideUsCanada(row.label.country));
  for (const row of located.filter((item) => item.label.kind === "hiring")) {
    const line = `@${row.post.authorHandle}${row.label.companyName ? ` {${row.label.companyName}}` : ""}: ${row.post.text.slice(0, 160)} :: ${row.label.leadReason || row.label.lead || "?"} | ${row.post.url}`;
    (row.label.lead === "strong" ? counters.strongLeads! : counters.weakLeads!).push(line);
  }
  const signals = located.filter((row) => row.label.kind !== "hiring" || row.label.lead === "strong");
  if (calls > 0) {
    counters.sources.x = { seen: posts.size, kept: signals.length, ...(failures >= 5 && !posts.size ? { error: "every X search failed" } : {}) };
    counters.xFailedBatches = labels.llmFallbackBatches;
    counters.xUnknownCountry = signals.filter((row) => !row.label.country).length;
    counters.xRulesMissed = labels.rulesMissed;
    counters.xRecallChecked = labels.recallChecked;
  }
  const raiseRows = signals.map((row) => ({ row, raise: raiseFromPost(row.post, row.label) })).filter((item): item is { row: typeof signals[number]; raise: RaiseRecord } => Boolean(item.raise));
  for (const { row, raise } of raiseRows) raise.companyDomain = row.companyDomain;
  // New companies the post didn't place: look up LinkedIn HQ (~$0.002 each, 15 a run).
  const knownDomains = new Set(companies.map((company) => company.domain));
  const unplaced = raiseRows.filter(({ raise }) => !raise.country && raise.companyDomain && !knownDomains.has(raise.companyDomain)).slice(0, 15);
  for (const item of unplaced) {
    try {
      const linkedinUrl = socialProfilesFromHtml(await getText(`https://${item.raise.companyDomain}/`)).linkedinUrl;
      if (!linkedinUrl) continue;
      const { data } = await tregCall("scrapecreators.x.v1-linkedin-company", { method: "GET", query: { url: linkedinUrl } }, treg);
      const country = parseScrapeCreatorsCompany(data)?.country;
      if (!country) continue;
      item.raise.country = country === "US" || country === "CA" ? country : "other";
      counters.located!.push(`${item.raise.companyName} (${item.raise.companyDomain}): ${country}${item.raise.country === "other" ? ", dropped (outside US/Canada)" : ""}`);
    } catch (error) {
      if (error instanceof TregBudgetExceeded) break;
    }
  }
  const placed = raiseRows.filter(({ raise }) => raise.country !== "other");
  const raises = await checkedRaises(placed.map(({ row, raise }) => ({ raise, evidence: `X post by ${row.post.authorName} (@${row.post.authorHandle}): ${row.post.text}` })), llm);
  await aviatoStep(raises);
  return {
    llm_fallback_batches: labels.llmFallbackBatches,
    calls, posts: posts.size, hiring: signals.filter((row) => row.label.kind === "hiring").length, raises: raises.length,
    stored_posts: await write("x_posts", signals), stored_raises: await write("raises", raises),
  };
}

// Weekly Treg LinkedIn job search (~$0.00045/call). Runs as before; set
// LINKEDIN_FALLBACK=off to stop it. Zero-job companies go first, since those
// are the ones the free boards can't explain.
async function runLinkedIn(companies: Company[], treg: TregDeps, llm: LlmDeps) {
  if ((env.LINKEDIN_FALLBACK || "on").toLowerCase() === "off") return { skipped: "LINKEDIN_FALLBACK is off" };
  const checked = new Map((await context<{ companyDomain: string; lastSeenAt: string }>("linkedin")).map((row) => [row.companyDomain, row.lastSeenAt]));
  const targets = companies.filter((company) => !company.careersUrl || company.openJobCount === 0)
    .filter((company) => !checked.has(company.domain) || now.getTime() - Date.parse(checked.get(company.domain)!) > 14 * 86_400_000)
    .sort((a, b) => Number(a.openJobCount !== 0) - Number(b.openJobCount !== 0))
    .slice(0, maxCalls || 60);
  const rows = [];
  let calls = 0;
  let rejected = 0;
  for (const company of targets) {
    try {
      const { data } = await tregCall("crawl4ai.linkedin.search.jobs", { method: "POST", body: { query: `"${company.name}"`, location: "United States", posted: "month", limit: 25 } }, treg);
      calls += 1;
      const candidates = postingsForCompany(parseLinkedInJobs(data), company.name).filter((posting) => isUsCanadaLocation(posting.location));
      const confirmed = await confirmEmployer(company, candidates, llm);
      rejected += candidates.length - confirmed.accepted.length;
      for (const posting of confirmed.accepted) rows.push({ ...posting, companyDomain: company.domain });
    } catch (error) {
      if (error instanceof TregBudgetExceeded) break;
    }
  }
  if (calls > 0) counters.sources.linkedin = { seen: rows.length + rejected, kept: rows.length };
  return { calls, companies: targets.length, postings: rows.length, rejected_name_collisions: rejected, stored: await write("linkedin", rows) };
}

async function runHeadcount(companies: Company[], treg: TregDeps) {
  const month = now.toISOString().slice(0, 7);
  const snapped = new Set((await context<{ companyDomain: string; observedOn: string }>("headcount")).filter((row) => row.observedOn.startsWith(month)).map((row) => row.companyDomain));
  const targets = companies.filter((company) => company.linkedinUrl && company.openJobCount >= 1 && !snapped.has(company.domain))
    .sort((a, b) => b.openJobCount - a.openJobCount).slice(0, maxCalls || 150);
  const rows = [];
  const provider = headcountProviderFromEnv(env);
  for (const company of targets) {
    try {
      const { data } = provider === "blitz"
        ? await tregCall("blitzapi.companies.enrich", { method: "POST", body: { company_linkedin_url: company.linkedinUrl! } }, treg)
        : await tregCall("scrapecreators.x.v1-linkedin-company", { method: "GET", query: { url: company.linkedinUrl! } }, treg);
      const observation = provider === "blitz" ? parseBlitzCompany(data, company.linkedinUrl!) : parseScrapeCreatorsCompany(data);
      if (observation) rows.push({ companyDomain: company.domain, observedOn: now.toISOString().slice(0, 10), employeeCount: observation.employeeCount, source: "linkedin", sourceUrl: company.linkedinUrl! });
    } catch (error) {
      if (error instanceof TregBudgetExceeded) break;
    }
  }
  if (targets.length) counters.sources.headcount = { seen: targets.length, kept: rows.length };
  return { provider, companies: targets.length, snapshots: rows.length, stored: await write("headcount", rows) };
}

async function runTrackers(companies: Company[], llm: LlmDeps) {
  const [jobs, raises, headcount, linkedin] = await Promise.all([
    context<ContextJob>("jobs"),
    context<ContextRaise>("raises"),
    context<{ companyDomain: string; observedOn: string; employeeCount: number }>("headcount"),
    context<LinkedInRepostRow>("linkedin-postings"),
  ]);
  const roles = await classifyTitles([...new Set(jobs.map((item) => item.title))], llm);
  const snapshots = computeTrackers({ companies, jobs, raises, headcount, roles, linkedin, now });
  counters.raisedNoBoard = raisedWithoutBoard(companies, raises, now);
  // Ghost check: are a sample of long-open postings really still open?
  const old = oldPostingSample(jobs, now, 10, runKey.slice(0, 22));
  counters.oldPostings = { checked: 0, live: [], gone: [] };
  for (const posting of old) {
    try {
      const response = await fetch(posting.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000), redirect: "follow" });
      const body = response.ok ? await response.text() : (await response.body?.cancel(), "");
      const line = `${posting.title} (${posting.companyDomain}) ${posting.url}`;
      (postingStillLive(response.status, posting.url, response.url || posting.url, body) ? counters.oldPostings.live : counters.oldPostings.gone).push(line);
      counters.oldPostings.checked += 1;
    } catch { /* unreachable is not evidence either way */ }
    await sleep(300);
  }
  return {
    companies: snapshots.length,
    expected: snapshots.filter((item) => item.expected.status === "expected").length,
    scored_ghost: snapshots.filter((item) => item.ghost.score !== null).length,
    stored: await write("trackers", snapshots),
  };
}

/**
 * Free raise confirmation + public LinkedIn headcount (lib/radar/free-check).
 * Paid Aviato / Blitz run per item only when AVIATO_CONFIRM=on / HEADCOUNT_PROVIDER=blitz.
 */
async function runFreeCheckJob(companies: Company[]) {
  const config = freeCheckConfigFromEnv(env);
  const driver = await createDriver(env);
  const secUserAgent = env.SEC_USER_AGENT?.trim().replace(/^["']|["']$/g, "") || null;
  const aviato = aviatoConfigFromEnv(env);
  const paid: PaidRoutes = { raise: null, headcount: null };
  if (aviato.enabled && tregFactory) {
    paid.raise = async (raise) => {
      const record: RaiseRecord = { id: raise.id, companyName: raise.companyName, companyDomain: raise.companyDomain, roundType: raise.roundType, roundInferred: raise.roundInferred, amountUsd: raise.amountUsd, announcedOn: raise.announcedOn, sourceKind: raise.sourceKind as RaiseRecord["sourceKind"], sourceUrl: raise.sourceUrl, evidenceUrl: raise.sourceUrl, investors: [], industry: null, region: raise.region, country: null, confidence: 50 };
      const report = await confirmRaises([record], [], { ...aviato, maxPerRun: 1 }, tregFactory, now);
      const status = record.confirmStatus;
      if (!status || report.checked === 0) return null;
      return { status, note: report.corrected[0] || `Aviato ${status}` };
    };
  }
  if (headcountProviderFromEnv(env) === "blitz" && tregFactory) {
    const deps = tregFactory();
    paid.headcount = async (company) => {
      const { data } = await tregCall("blitzapi.companies.enrich", { method: "POST", body: { company_linkedin_url: company.linkedinUrl! } }, deps);
      const observation = parseBlitzCompany(data, company.linkedinUrl!);
      return observation ? { employeeCount: observation.employeeCount } : null;
    };
  }
  let history: LedgerRow[] = [];
  if (!probe) {
    try { history = (await api<{ rows: LedgerRow[] }>("/api/internal/radar/context?part=free-check")).rows; } catch (error) { console.warn(`free-check history unavailable: ${(error as Error).message.slice(0, 120)}`); }
  }
  const storedRaises = (await context<StoredRaise & Record<string, unknown>>("raises")) as StoredRaise[];
  const month = now.toISOString().slice(0, 7);
  const snapped = new Set((await context<{ companyDomain: string; observedOn: string }>("headcount")).filter((row) => row.observedOn.startsWith(month)).map((row) => row.companyDomain));
  const checkCompanies: CheckCompany[] = companies.map((company) => ({ name: company.name, domain: company.domain, linkedinUrl: company.linkedinUrl, openJobCount: company.openJobCount }));
  let result;
  try {
    result = await runFreeCheck({ raises: storedRaises, companies: checkCompanies, headcountSnappedThisMonth: snapped, history, now, config },
      { fetcher: fetch, driver, secUserAgent, sleep: async (ms) => { await sleep(ms); }, paid });
  } finally {
    await driver.close?.();
  }
  const written = {
    confirmations: await write("confirmations", result.confirmations),
    headcount: await write("headcount", result.headcount),
    ledger: await write("free_check_ledger", result.ledger),
  };
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, renderFreeCheckReport(result, config, driver.name, runKey));
  for (const row of result.reliability.filter((item) => item.recommendPaid)) {
    console.log(`::warning title=Free check::${row.method} answered ${Math.round((row.rate || 0) * 100)}% of ${row.attempts} attempts (below ${Math.round(config.minReliability * 100)}%): paid fallback recommended. Not enabled automatically.`);
  }
  return { driver: driver.name, counts: result.counts, reliability: result.reliability, paid_enabled: { raise: Boolean(paid.raise), headcount: Boolean(paid.headcount) }, stored: written };
}

type DomainlessRaise = {
  id: string; companyName: string; companyDomain: string | null; country: RaiseRecord["country"]; confidence: number;
  announcedOn: string; sourceKind: string; sourceUrl: string; evidenceJson?: string;
};

/**
 * Free domain resolution for raises stored without one (nearly all Form D).
 * Verified domains are saved on the raise and queued for board discovery
 * through /api/internal/radar/raise-domains. Env: RADAR_DOMAIN_MAX_RAISES (40),
 * RADAR_DOMAIN_MAX_MINUTES (12).
 */
async function runResolveDomains() {
  const maxRaises = Number(env.RADAR_DOMAIN_MAX_RAISES) >= 0 && env.RADAR_DOMAIN_MAX_RAISES ? Number(env.RADAR_DOMAIN_MAX_RAISES) : 40;
  const deadline = Date.now() + (Number(env.RADAR_DOMAIN_MAX_MINUTES) || 12) * 60_000;
  const stored: DomainlessRaise[] = probe
    ? keptRaises.map((raise, index) => ({ ...raise, id: raise.id || `probe-${index}`, evidenceJson: JSON.stringify([raise.evidenceUrl]) }))
    : await context<DomainlessRaise>("raises");
  const targets = raisesNeedingDomain(stored.map((raise) => ({ ...raise, confidence: Number(raise.confidence) || 0 })), maxCalls || maxRaises);
  const fetcher = pacedFetcher(fetch);
  const found: Array<{ raiseId: string; companyName: string; domain: string; websiteUrl: string; sourceKind: string; evidenceUrl: string; announcedOn: string }> = [];
  const misses: string[] = [];
  let attempted = 0;
  for (const raise of targets) {
    if (Date.now() > deadline) break;
    attempted += 1;
    let evidence: string[] = [];
    try { evidence = JSON.parse(raise.evidenceJson || "[]"); } catch { /* none */ }
    evidence = [...new Set([raise.sourceUrl, ...evidence].filter(Boolean))];
    const outcome = await resolveRaiseDomain({ companyName: raise.companyName, evidence }, fetcher);
    const tried = outcome.tried.map((item) => `${item.domain}:${item.reason}`).join(", ");
    note("domains", Boolean(outcome.domain), `DOMAIN ${outcome.domain ? `FOUND ${outcome.domain} [${outcome.method}]` : "miss"} ${raise.companyName} :: ${tried}`);
    if (!outcome.domain || !outcome.websiteUrl) { misses.push(raise.companyName); continue; }
    found.push({
      raiseId: raise.id, companyName: raise.companyName, domain: outcome.domain, websiteUrl: outcome.websiteUrl,
      sourceKind: raise.sourceKind, evidenceUrl: raise.sourceKind === "form_d" ? raise.sourceUrl : evidence.find((url) => url !== raise.sourceUrl) || raise.sourceUrl,
      announcedOn: raise.announcedOn,
    });
  }
  if (attempted) counters.sources.domains = { seen: attempted, kept: found.length };
  let written: unknown = null;
  if (dryRun) {
    console.log(`[dry-run] would attach ${found.length} raise domains; samples:\n${JSON.stringify(found.slice(0, 5), null, 1)}`);
  } else if (found.length) {
    const totals = { received: 0, registered: 0, raisesUpdated: 0, queued: 0 };
    for (let index = 0; index < found.length; index += 100) {
      const result: typeof totals = await api("/api/internal/radar/raise-domains", { method: "POST", body: JSON.stringify({ run_key: runKey, records: found.slice(index, index + 100) }) });
      for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += Number(result[key]) || 0;
    }
    written = totals;
  }
  return { eligible: targets.length, attempted, resolved: found.length, hit_rate: attempted ? Math.round((found.length / attempted) * 100) / 100 : null, samples: found.slice(0, 10).map((item) => `${item.companyName} -> ${item.domain}`), misses: misses.slice(0, 10), written };
}

/** Public list of who serves the model, at what price (probe runs only). */
async function printOpenRouterEndpoints(model: string) {
  try {
    const response = await fetch(`https://openrouter.ai/api/v1/models/${model}/endpoints`, { signal: AbortSignal.timeout(20_000) });
    const payload = await response.json() as { data?: { endpoints?: Array<{ provider_name?: string; tag?: string; quantization?: string; pricing?: Record<string, string>; supported_parameters?: string[] }> } };
    const perM = (value?: string) => (Number(value || 0) * 1_000_000).toFixed(3);
    for (const endpoint of payload.data?.endpoints || []) {
      const price = endpoint.pricing || {};
      console.log(`openrouter endpoint: ${endpoint.tag || endpoint.provider_name} in=$${perM(price.prompt)}/M out=$${perM(price.completion)}/M quant=${endpoint.quantization || "?"} reasoning=${endpoint.supported_parameters?.includes("reasoning") ?? "?"} json=${endpoint.supported_parameters?.includes("response_format") ?? "?"}`);
    }
    if (!payload.data?.endpoints?.length) console.log(`openrouter endpoints for ${model}: none listed (HTTP ${response.status})`);
  } catch (error) {
    console.warn(`openrouter endpoints lookup failed: ${(error as Error).message}`);
  }
}

/** Probe: is SEC refusing one host or all of them? */
async function probeSec() {
  const userAgent = env.SEC_USER_AGENT?.trim().replace(/^["']|["']$/g, "");
  if (!userAgent) return;
  const urls = [
    "https://www.sec.gov/files/company_tickers.json",
    "https://efts.sec.gov/LATEST/search-index?forms=D&dateRange=custom&startdt=2026-12-01&enddt=2026-12-09",
    "https://data.sec.gov/submissions/CIK0000320193.json",
  ];
  for (const url of urls) {
    const where = `${new URL(url).host}${new URL(url).pathname}`;
    try {
      const response = await fetch(url, { headers: { "User-Agent": userAgent, "Accept-Encoding": "gzip, deflate" }, signal: AbortSignal.timeout(20_000) });
      const body = (await response.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      console.log(`sec check ${where}: HTTP ${response.status}${response.ok ? "" : ` :: ${body.slice(0, 200)}`}`);
    } catch (error) {
      console.log(`sec check ${where}: ${(error as Error).message}`);
    }
  }
}

async function main() {
  const jobs = ["profiles", "form-d", "news", "resolve-domains", "x", "linkedin", "headcount", "trackers", "free-check", "all-free", "probe"];
  if (!jobs.includes(job)) throw new Error(`Unknown job "${job}". Use one of: ${jobs.join(", ")}`);
  const ledger = await openingLedger();
  const cache = await fileCache();
  const llmErrors = new Map<string, number>();
  const usage = { calls: 0, prompt: 0, completion: 0, reasoning: 0, usd: 0, reported: 0, providers: {} as Record<string, number>, byTask: {} as Record<string, number> };
  const llm: LlmDeps = {
    config: llmConfigFromEnv(env), cache, ledger,
    onUsage: (item) => {
      usage.calls += 1; usage.prompt += item.promptTokens; usage.completion += item.completionTokens;
      usage.reasoning += item.reasoningTokens; usage.usd += item.costUsd; usage.reported += item.costReported ? 1 : 0;
      const provider = item.provider || "?";
      usage.providers[provider] = (usage.providers[provider] || 0) + 1;
      usage.byTask[item.task] = (usage.byTask[item.task] || 0) + item.costUsd;
    },
    onError: (reason) => llmErrors.set(reason.slice(0, 160), (llmErrors.get(reason.slice(0, 160)) || 0) + 1),
  };
  console.log(`llm: ${llm.config ? `${llm.config.baseUrl} ${llm.config.models.fast} reasoning=${llm.config.reasoningEffort}` : "not configured (rules only)"}`);
  if (probe && llm.config?.baseUrl.includes("openrouter.ai")) await printOpenRouterEndpoints(llm.config.models.fast);
  const tregConfig = tregConfigFromEnv(env);
  const treg = (): TregDeps => {
    if (!tregConfig) throw new Error("TREG_TOKEN is required for this job");
    return { config: tregConfig, ledger };
  };
  tregFactory = tregConfig ? treg : null;
  const companies = await context<Company>("companies");
  if (probe) {
    // Fill X and LinkedIn links for the busiest companies so paid probes have targets.
    for (const company of [...companies].sort((a, b) => b.openJobCount - a.openJobCount).slice(0, 25)) {
      try {
        const found = socialProfilesFromHtml(await getText(`https://${company.domain}/`));
        company.xHandle = found.xHandle;
        company.linkedinUrl = found.linkedinUrl;
      } catch { /* skip */ }
    }
    console.log(`probe: ${companies.length} companies, ${companies.filter((c) => c.xHandle).length} X handles, ${companies.filter((c) => c.linkedinUrl).length} LinkedIn pages found`);
  }
  const results: Record<string, unknown> = {};
  const run = async (name: string, fn: () => Promise<unknown>) => {
    try { results[name] = await fn(); } catch (error) { results[name] = { error: (error as Error).message }; process.exitCode = 1; }
  };
  if (job === "profiles" || job === "all-free") await run("profiles", () => runProfiles(companies));
  if (job === "form-d" || job === "all-free") await run("form-d", () => runFormD(companies, llm));
  if (job === "news" || job === "all-free") await run("news", () => runNews(companies, llm));
  if (job === "probe") {
    await probeSec();
    await run("form-d", () => runFormD(companies, llm));
    await run("news", () => runNews(companies, llm));
  }
  // After raises are written, so stored ids exist; before trackers, so new domains count.
  if (["form-d", "news", "resolve-domains", "all-free", "probe"].includes(job)) await run("domains", () => runResolveDomains());
  if (job === "x" || job === "probe") await run("x", () => runX(companies, llm, treg()));
  if (job === "linkedin" || job === "probe") await run("linkedin", () => runLinkedIn(companies, treg(), llm));
  if (job === "headcount" || job === "probe") await run("headcount", () => runHeadcount(companies, treg()));
  if (job === "free-check") await run("free-check", () => runFreeCheckJob(companies));
  if (job === "trackers" || job === "all-free") await run("trackers", () => runTrackers(companies, llm));
  await cache.save();
  const spend = summarizeSpend(ledger.entries);
  if (spend.length && !dryRun) await write("spend", spend);
  if (probe && audit.length) console.log(`----- audit (${audit.length}) -----\n${audit.map((line) => line.text).join("\n")}\n----- end audit -----`);
  // Mistake #3: raises with no known company would add new companies.
  counters.newCompanies = newCompanyFlags(keptRaises, companies);
  counters.llmConfigured = Boolean(llm.config);
  counters.llmCalls = usage.calls;
  counters.llmErrors = Object.fromEntries(llmErrors);
  counters.providerRates = providerFailureRates(usage.providers, counters.llmErrors);
  const health = checkHealth(counters);
  for (const failure of health.failures) console.log(`::error title=Radar::${failure}`);
  for (const warning of health.warnings) console.log(`::warning title=Radar::${warning}`);
  if (env.GITHUB_STEP_SUMMARY) {
    await appendFile(env.GITHUB_STEP_SUMMARY, renderReport({ runKey, health, counters, audit, costUsd: usage.usd + spend.filter((item) => item.kind === "treg").reduce((sum, item) => sum + item.usd, 0) }));
  }
  // A broken source or LLM turns the run red, and GitHub emails the owner.
  if (health.failures.length) process.exitCode = 1;
  console.log(JSON.stringify({ run_key: runKey, results, llm_errors: Object.fromEntries(llmErrors), llm_usage: usage, spend }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
