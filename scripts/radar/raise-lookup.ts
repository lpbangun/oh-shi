/**
 * Raise -> website -> careers page or job board -> open roles, for recent
 * Seed and Series A raises. Free: SEC filings, TinyFish search (own key), the
 * companies' own pages and public job feeds. No AI and no paid call.
 *
 *   pnpm exec tsx scripts/radar/raise-lookup.ts --sample <file.json> [--set A]   (reads only, prints a report)
 *
 * Env: TINYFISH_API_KEY, SEC_USER_AGENT, HEADLESS_CHANNEL / HEADLESS_EXECUTABLE,
 *   LOOKUP_CONCURRENCY (6), LOOKUP_DEADLINE_MIN (40)
 */
import { readFile } from "node:fs/promises";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { rolesFromCareersPage, type PageRole } from "../../lib/careers-page-roles";
import { pickCareersLink } from "../../lib/headless-detect";
import { findCompanySite, formDContact, type FormDContact, type RaiseFacts, type SearchHit } from "../../lib/radar/company-site";
import { pacedFetcher } from "../../lib/radar/domain-resolve";
import { PlaywrightDriver, RobotsGuardedDriver } from "../../lib/radar/free-check/driver";
import { htmlToText } from "../../lib/radar/free-check/text";
import { parseTinyfishSearch } from "../../lib/radar/news-search";
import { resolveCompany, type ResolveResult } from "../../lib/sources/registry";
import { loadYcDirectory, makeContext, nodeAdapters, pool, summary, writeReport, ycIdentity } from "../sources/shared";

type ApiRaise = { id: string; company_name: string; company_domain: string | null; round_type: string; amount_usd: number | null; announced_on: string; source_kind: string; evidence: string[] };

const env = process.env;
const args = process.argv.slice(2);
const flag = (name: string) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined; };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** TinyFish allows 30 searches a minute: one shared 2.1 s pacer, one retry on 429. */
let nextSearch = 0;
const searchErrors = new Map<string, number>();
async function search(query: string): Promise<SearchHit[]> {
  if (!env.TINYFISH_API_KEY) throw new Error("TINYFISH_API_KEY is not set");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const at = Math.max(Date.now(), nextSearch);
    nextSearch = at + 2_100;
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
      if (response.status !== 429 && response.status < 500) return [];
      nextSearch = Date.now() + 15_000;
    } catch (error) {
      const reason = (error as Error).message.slice(0, 60);
      searchErrors.set(reason, (searchErrors.get(reason) || 0) + 1);
    }
  }
  return [];
}

async function contactFor(raise: ApiRaise): Promise<FormDContact | null> {
  const filing = raise.evidence.find((url) => /sec\.gov\/Archives\/.*primary_doc\.xml/.test(url));
  if (!filing || !env.SEC_USER_AGENT) return null;
  const response = await fetch(filing, { headers: { "User-Agent": env.SEC_USER_AGENT }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) { await response.body?.cancel(); return null; }
  return formDContact(await response.text());
}

type CareersRead = { url: string | null; roles: PageRole[]; text: string; error: string | null };

async function readCareers(websiteUrl: string, driver: RobotsGuardedDriver): Promise<CareersRead> {
  const out: CareersRead = { url: null, roles: [], text: "", error: null };
  try {
    const home = await driver.get(websiteUrl);
    const anchors = [...home.html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((match) => ({ href: match[1], text: htmlToText(match[2]) }));
    const linked = pickCareersLink(anchors, home.finalUrl);
    for (const url of [...new Set([linked, new URL("/careers", home.finalUrl).href, new URL("/jobs", home.finalUrl).href].filter((value): value is string => Boolean(value)))]) {
      const page = await driver.get(url);
      if (page.status >= 400 || page.text.length < 80) continue;
      // Many sites answer an unknown address with their home page.
      if (page.text.slice(0, 400) === home.text.slice(0, 400)) continue;
      if (/\b(?:404|page not found|page (?:doesn|does no)t exist)\b/i.test(page.text.slice(0, 600))) continue;
      out.url = page.finalUrl;
      out.text = page.text;
      out.roles = rolesFromCareersPage(page.html, page.finalUrl);
      break;
    }
  } catch (error) {
    out.error = (error as Error).message.slice(0, 120);
  }
  return out;
}

/** The part of a careers page that talks about open roles, for the report. */
const excerpt = (text: string) => { const at = text.search(/open (?:roles?|positions?)|current openings|opportunit|we(?:'|’)re hiring|vacanc/i); return text.replace(/\s+/g, " ").slice(Math.max(0, at - 100), Math.max(0, at - 100) + 900); };

async function main() {
  const file = flag("sample");
  if (!file) throw new Error("Pass --sample <file.json>.");
  const sample = JSON.parse(await readFile(file, "utf8")) as Record<string, ApiRaise[]>;
  const raises = (flag("set") || "A").split(",").flatMap((name) => (sample[name.trim()] || []).map((raise) => ({ ...raise, set: name.trim() })));
  const deadline = Date.now() + (Number(env.LOOKUP_DEADLINE_MIN) || 40) * 60_000;
  const yc = new Map<string, string>();
  try { for (const company of await loadYcDirectory()) { const identity = ycIdentity(company); if (identity?.ycSlug) yc.set(identity.domain, identity.ycSlug); } } catch { /* optional */ }
  const { adapters, close } = nodeAdapters();
  const free = adapters.filter((adapter) => adapter.tier === "free");
  const context = makeContext();
  const inner = new PlaywrightDriver({ channel: env.HEADLESS_CHANNEL || "chrome", executablePath: env.HEADLESS_EXECUTABLE || undefined });
  const driver = new RobotsGuardedDriver(inner);
  const fetcher = pacedFetcher(fetch, { perHostMs: 800, timeoutMs: 15_000 });
  const rows: Array<Record<string, unknown>> = [];
  const tally = { raises: 0, site: 0, careers: 0, board: 0, pageRoles: 0, publishable: 0, unreadCareers: 0 };
  await pool(raises, Number(env.LOOKUP_CONCURRENCY) || 6, async (raise) => {
    if (Date.now() > deadline) return;
    const contact = await contactFor(raise).catch(() => null);
    const facts: RaiseFacts = { companyName: raise.company_name, evidence: raise.evidence, sourceKind: raise.source_kind, roundType: raise.round_type, amountUsd: raise.amount_usd, contact };
    const hits: SearchHit[] = [];
    const site = await findCompanySite(facts, { fetcher, render: (url) => driver.get(url), search: async (query) => { const found = await search(query); hits.push(...found); return found; } });
    let result: ResolveResult | null = null;
    let careers: CareersRead | null = null;
    if (site.domain && site.websiteUrl) {
      result = await resolveCompany({ name: raise.company_name, domain: site.domain, websiteUrl: site.websiteUrl, ycSlug: yc.get(site.domain) || null }, free, context, "first");
      if (!result.board && !result.structuredUrl) careers = await readCareers(site.websiteUrl, driver);
    }
    // The site publishes a page only when it can read it without a browser: use the same reader here.
    let publishable: string[] | undefined;
    if (careers?.url && careers.roles.length) {
      publishable = await fetchCanonicalBoard("structured", careers.url, fetcher).then((board) => board.jobs.map((job) => `${job.title} | ${job.location}`), (error: Error) => [`error: ${error.message.slice(0, 120)}`]);
    }
    tally.raises += 1;
    if (publishable?.length && !publishable[0].startsWith("error:")) tally.publishable += 1;
    if (site.domain) tally.site += 1;
    if (result?.board) tally.board += 1;
    if (result?.board || result?.structuredUrl || careers?.url) tally.careers += 1;
    if (careers?.roles.length) tally.pageRoles += 1;
    if (careers?.url && !careers.roles.length) tally.unreadCareers += 1;
    const row = { set: raise.set,
      company: raise.company_name, stored: raise.company_domain, filing: Boolean(contact), site: site.domain, reason: site.reason, proofs: site.proofs,
      candidates: site.candidates.map((item) => `${item.domain}[${item.from}] ${item.reject || item.proofs.join("+") || "no proof"} "${item.title.slice(0, 70)}"`),
      board: result?.board ? `${result.board.provider}:${result.board.boardId} (${result.board.jobs}) by ${result.foundBy}` : result?.structuredUrl || null,
      boardNotes: result && !result.board ? result.runs.map((run) => `${run.adapter}: ${run.error || run.note || "-"}`).join("; ").slice(0, 300) : undefined,
      searches: site.searches, careersUrl: careers?.url, roles: careers?.roles.map((role) => `${role.title} -> ${role.applyUrl}`), publishable, careersText: careers?.url && !careers.roles.length ? excerpt(careers.text) : undefined, careersError: careers?.error || undefined,
      hits: hits.slice(0, 40).map((hit) => `${hit.url.slice(0, 90)} | ${hit.title.slice(0, 80)}`).slice(0, 8),
    };
    rows.push(row);
    console.log(`ROW ${JSON.stringify(row)}`);
  });
  await Promise.race([Promise.all([close(), driver.close()]), sleep(10_000)]);
  writeReport("artifacts/raise-lookup/report.json", JSON.stringify(rows, null, 1));
  summary(`raise lookup: ${JSON.stringify(tally)} searchErrors=${JSON.stringify(Object.fromEntries(searchErrors))}`);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
