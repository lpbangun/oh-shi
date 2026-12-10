/**
 * Scheduled radar runner. Runs in GitHub Actions (free on this public repo) or
 * on any box with Node 22. Fetches sources, classifies with the LLM layer,
 * and writes batches to the app's protected /api/internal/radar routes.
 *
 * Usage: tsx scripts/radar/run.ts <job> [--max-calls=N] [--dry-run]
 * Jobs: profiles | form-d | news | x | linkedin | headcount | trackers | all-free
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN (required; OHSHI_BASE_URL / INGEST_TOKEN also accepted)
 *      TREG_TOKEN, TREG_MONTHLY_CAP_USD (x, linkedin, headcount)
 *      LLM_API_KEY, LLM_BASE_URL, LLM_MODEL_FAST, LLM_MODEL_SMART, LLM_MONTHLY_BUDGET_USD
 *      SEC_USER_AGENT (form-d; SEC asks for a contact in the User-Agent)
 *      RADAR_CACHE_DIR (LLM cache file, persisted by actions/cache)
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { completeJson, llmConfigFromEnv, type LlmCache, type LlmDeps } from "../../lib/radar/llm";
import { memorySpendLedger, summarizeSpend, type SpendLedger } from "../../lib/radar/spend";
import { tregCall, tregConfigFromEnv, TregBudgetExceeded, type TregDeps } from "../../lib/radar/treg";
import { amountUsdFromText, normalizeCompanyName, roundTypeFromText, type RaiseRecord } from "../../lib/radar/raises";
import { formDToRaise, parseDailyFormIndex, parseFormD, primaryDocUrl } from "../../lib/radar/form-d";
import { X_KEYWORD_QUERIES, classifyPosts, domainFromUrl, handleBatchQueries, jobLinks, parseGetXApiSearch, raiseFromPost, type XPost } from "../../lib/radar/x-signals";
import { isUsCanadaLocation, parseLinkedInJobs, parseScrapeCreatorsCompany, postingsForCompany, socialProfilesFromHtml } from "../../lib/radar/linkedin";
import { classifyTitles } from "../../lib/radar/roles";
import { computeTrackers, type ContextCompany, type ContextJob, type ContextRaise } from "../../lib/radar/compute-trackers";
import { companyNameFromFundingTitle } from "../../lib/funding-discovery";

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
    id: String(item.id), name: String(item.name), domain: String(item.domain),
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

async function openingLedger(): Promise<SpendLedger & { entries: ReturnType<typeof memorySpendLedger>["entries"] }> {
  if (probe) return memorySpendLedger();
  try {
    const spend: { totals: { llm: number; treg: number } } = await api("/api/internal/radar/context?part=spend");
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
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} ${url}`);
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

async function runFormD(companies: Company[]) {
  const userAgent = required("SEC_USER_AGENT");
  const byName = companiesByName(companies);
  const raises: RaiseRecord[] = [];
  const days = Number(flag("days")) || (probe ? 1 : 3);
  let filings = 0;
  for (let back = 1; back <= days + 2; back += 1) {
    const day = new Date(now.getTime() - back * 86_400_000);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    const stamp = day.toISOString().slice(0, 10).replaceAll("-", "");
    const quarter = Math.floor(day.getUTCMonth() / 3) + 1;
    let index: string;
    try {
      index = await getText(`https://www.sec.gov/Archives/edgar/daily-index/${day.getUTCFullYear()}/QTR${quarter}/form.${stamp}.idx`, userAgent);
    } catch {
      continue; // holiday or not yet published
    }
    for (const entry of parseDailyFormIndex(index).filter((item) => item.formType === "D").slice(0, probe ? 40 : (maxCalls || 400))) {
      const url = primaryDocUrl(entry);
      if (!url) continue;
      await sleep(150); // well under SEC's 10 requests/second
      try {
        const filing = parseFormD(await getText(url, userAgent));
        filings += 1;
        const raise = formDToRaise(filing, { filedOn: entry.filedOn, url, currentYear: now.getUTCFullYear() });
        if (!raise) continue;
        raise.companyDomain = byName.get(normalizeCompanyName(raise.companyName))?.domain || null;
        raises.push(raise);
      } catch {
        // One bad filing never stops the run.
      }
    }
  }
  return { filings, raises: raises.length, matched: raises.filter((raise) => raise.companyDomain).length, stored: await write("raises", raises) };
}

const DEFAULT_FEEDS = ["https://techcrunch.com/category/venture/feed/", "https://news.crunchbase.com/feed/"];

function rssItems(xml: string) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => {
    const field = (name: string) => (match[1].match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'").replace(/\s+/g, " ").trim();
    return { title: field("title"), link: field("link"), pubDate: field("pubDate"), description: field("description").slice(0, 600) };
  });
}

async function runNews(companies: Company[], llm: LlmDeps) {
  const byName = companiesByName(companies);
  const feeds = env.RADAR_NEWS_FEEDS ? env.RADAR_NEWS_FEEDS.split(",").map((item) => item.trim()) : DEFAULT_FEEDS;
  const raises: RaiseRecord[] = [];
  for (const feed of feeds) {
    let items: ReturnType<typeof rssItems> = [];
    try { items = rssItems(await getText(feed)); } catch (error) { console.warn(`feed failed ${feed}: ${(error as Error).message}`); continue; }
    for (const item of items) {
      const text = `${item.title}. ${item.description}`;
      const amount = amountUsdFromText(text);
      if (!amount || !/\b(raise|raises|raised|funding|round|seed|series)\b/i.test(text) || !/^https:\/\//.test(item.link)) continue;
      let name = companyNameFromFundingTitle(item.title);
      if (!name) {
        const extracted = await completeJson({
          task: "news_company_v1",
          system: "Extract the startup that raised money in this headline. company=null if none.",
          user: JSON.stringify({ schema: '{"company":"name or null"}', headline: item.title, summary: item.description }),
          maxTokens: 60,
          validate: (value) => {
            const company = (value as { company?: unknown })?.company;
            return typeof company === "string" && company.trim() ? { company: company.trim() } : null;
          },
        }, llm);
        name = extracted.value?.company || null;
      }
      if (!name) continue;
      const published = Date.parse(item.pubDate);
      raises.push({
        companyName: name,
        companyDomain: byName.get(normalizeCompanyName(name))?.domain || null,
        roundType: roundTypeFromText(text),
        roundInferred: false,
        amountUsd: amount,
        announcedOn: (Number.isFinite(published) ? new Date(published) : now).toISOString().slice(0, 10),
        sourceKind: "news",
        sourceUrl: feed,
        evidenceUrl: item.link,
        investors: [],
        industry: null,
        region: null,
        country: null,
        confidence: 60,
      });
    }
  }
  return { raises: raises.length, stored: await write("raises", raises) };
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
  const labels = await classifyPosts([...posts.values()], llm);
  const rows = [...posts.values()].map((post) => {
    const label = labels.get(post.id)!;
    const companyDomain = handleToDomain.get(post.authorHandle.toLowerCase()) || domainFromUrl(post.authorWebsite);
    return { post, label, companyDomain, jobLinks: jobLinks(post) };
  });
  const signals = rows.filter((row) => row.label.kind !== "other");
  const raises = signals.map((row) => raiseFromPost(row.post, row.label)).filter((raise): raise is RaiseRecord => Boolean(raise));
  return {
    calls, posts: posts.size, hiring: signals.filter((row) => row.label.kind === "hiring").length, raises: raises.length,
    stored_posts: await write("x_posts", signals), stored_raises: await write("raises", raises),
  };
}

async function runLinkedIn(companies: Company[], treg: TregDeps) {
  const checked = new Map((await context<{ companyDomain: string; lastSeenAt: string }>("linkedin")).map((row) => [row.companyDomain, row.lastSeenAt]));
  const targets = companies.filter((company) => !company.careersUrl || company.openJobCount === 0)
    .filter((company) => !checked.has(company.domain) || now.getTime() - Date.parse(checked.get(company.domain)!) > 14 * 86_400_000)
    .slice(0, maxCalls || 60);
  const rows = [];
  let calls = 0;
  for (const company of targets) {
    try {
      const { data } = await tregCall("crawl4ai.linkedin.search.jobs", { method: "POST", body: { query: `"${company.name}"`, location: "United States", posted: "month", limit: 25 } }, treg);
      calls += 1;
      for (const posting of postingsForCompany(parseLinkedInJobs(data), company.name)) {
        if (isUsCanadaLocation(posting.location)) rows.push({ ...posting, companyDomain: company.domain });
      }
    } catch (error) {
      if (error instanceof TregBudgetExceeded) break;
    }
  }
  return { calls, companies: targets.length, postings: rows.length, stored: await write("linkedin", rows) };
}

async function runHeadcount(companies: Company[], treg: TregDeps) {
  const month = now.toISOString().slice(0, 7);
  const snapped = new Set((await context<{ companyDomain: string; observedOn: string }>("headcount")).filter((row) => row.observedOn.startsWith(month)).map((row) => row.companyDomain));
  const targets = companies.filter((company) => company.linkedinUrl && company.openJobCount >= 1 && !snapped.has(company.domain))
    .sort((a, b) => b.openJobCount - a.openJobCount).slice(0, maxCalls || 150);
  const rows = [];
  for (const company of targets) {
    try {
      const { data } = await tregCall("scrapecreators.x.v1-linkedin-company", { method: "GET", query: { url: company.linkedinUrl! } }, treg);
      const observation = parseScrapeCreatorsCompany(data);
      if (observation) rows.push({ companyDomain: company.domain, observedOn: now.toISOString().slice(0, 10), employeeCount: observation.employeeCount, source: "linkedin", sourceUrl: company.linkedinUrl! });
    } catch (error) {
      if (error instanceof TregBudgetExceeded) break;
    }
  }
  return { companies: targets.length, snapshots: rows.length, stored: await write("headcount", rows) };
}

async function runTrackers(companies: Company[], llm: LlmDeps) {
  const [jobs, raises, headcount] = await Promise.all([
    context<ContextJob>("jobs"),
    context<ContextRaise>("raises"),
    context<{ companyDomain: string; observedOn: string; employeeCount: number }>("headcount"),
  ]);
  const roles = await classifyTitles([...new Set(jobs.map((item) => item.title))], llm);
  const snapshots = computeTrackers({ companies, jobs, raises, headcount, roles, now });
  return {
    companies: snapshots.length,
    expected: snapshots.filter((item) => item.expected.status === "expected").length,
    scored_ghost: snapshots.filter((item) => item.ghost.score !== null).length,
    stored: await write("trackers", snapshots),
  };
}

async function main() {
  const jobs = ["profiles", "form-d", "news", "x", "linkedin", "headcount", "trackers", "all-free", "probe"];
  if (!jobs.includes(job)) throw new Error(`Unknown job "${job}". Use one of: ${jobs.join(", ")}`);
  const ledger = await openingLedger();
  const cache = await fileCache();
  const llm: LlmDeps = { config: llmConfigFromEnv(env), cache, ledger };
  const tregConfig = tregConfigFromEnv(env);
  const treg = (): TregDeps => {
    if (!tregConfig) throw new Error("TREG_TOKEN is required for this job");
    return { config: tregConfig, ledger };
  };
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
  if (job === "form-d" || job === "all-free") await run("form-d", () => runFormD(companies));
  if (job === "news" || job === "all-free") await run("news", () => runNews(companies, llm));
  if (job === "probe") {
    await run("form-d", () => runFormD(companies));
    await run("news", () => runNews(companies, llm));
  }
  if (job === "x" || job === "probe") await run("x", () => runX(companies, llm, treg()));
  if (job === "linkedin" || job === "probe") await run("linkedin", () => runLinkedIn(companies, treg()));
  if (job === "headcount" || job === "probe") await run("headcount", () => runHeadcount(companies, treg()));
  if (job === "trackers" || job === "all-free") await run("trackers", () => runTrackers(companies, llm));
  await cache.save();
  const spend = summarizeSpend(ledger.entries);
  if (spend.length && !dryRun) await write("spend", spend);
  console.log(JSON.stringify({ run_key: runKey, results, spend }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
