import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { AVIATO_ENDPOINT, aviatoConfigFromEnv, confirmAgainstRounds, confirmRaises, eligibleForConfirm, parseFundingRounds } from "../lib/radar/aviato";
import { checkHealth, renderReport, type RunCounters } from "../lib/radar/health";
import { RADAR_UPGRADE_COLUMNS } from "../lib/radar/schema-sql";
import { headcountProviderFromEnv, parseBlitzCompany, parseLinkedInJobs, parseScrapeCreatorsCompany } from "../lib/radar/linkedin";
import { llmConfigFromEnv, memoryLlmCache, type LlmDeps } from "../lib/radar/llm";
import { dedupeItems, headlineToRaise, NEWS_FEEDS, newsFeedsFromEnv, passesRaisePrefilter, rssItems } from "../lib/radar/news";
import type { RaiseRecord } from "../lib/radar/raises";
import { findLinkedInReposts, repostReport, type LinkedInRepostRow } from "../lib/radar/reposts";
import { memorySpendLedger } from "../lib/radar/spend";
import { listRecentRaises, persistLinkedInPostings, persistRaises } from "../lib/radar/store";
import { ghostTracker, type GhostJob } from "../lib/radar/trackers";
import { TREG_STEPS, tregConfigFromEnv, type TregDeps } from "../lib/radar/treg";
import { validateRaise } from "../lib/radar/import";

const now = new Date("2026-12-13T00:00:00Z");
const fixture = (name: string) => readFile(`evals/fixtures/news/${name}.xml`, "utf8");
const rulesOnly = { config: null, cache: memoryLlmCache(), ledger: memorySpendLedger() };
const raise = (overrides: Partial<RaiseRecord> = {}): RaiseRecord => ({
  companyName: "Northwind Robotics", companyDomain: "northwind.example", roundType: "series_a", roundInferred: false,
  amountUsd: 18_000_000, announcedOn: "2026-12-09", sourceKind: "news", sourceUrl: "https://n/x", evidenceUrl: "https://n/x",
  investors: [], industry: null, region: null, country: "US", confidence: 70, ...overrides,
});

test("feed list covers US and Canada early and late stage and can be overridden", () => {
  const names = NEWS_FEEDS.map((feed) => feed.name).join("|");
  for (const expected of ["TechCrunch", "Crunchbase", "GlobeNewswire", "PR Newswire", "BetaKit", "FinSMEs", "AlleyWatch"]) assert.match(names, new RegExp(expected));
  assert.ok(NEWS_FEEDS.every((feed) => feed.url.startsWith("https://")));
  assert.equal(newsFeedsFromEnv(undefined).length, NEWS_FEEDS.length);
  assert.equal(newsFeedsFromEnv("https://betakit.com/feed/, http://insecure.example/x").length, 1);
});

test("fixture feeds parse and the rules prefilter drops non-raise items before any LLM call", async () => {
  const globe = rssItems(await fixture("globenewswire"));
  assert.equal(globe.length, 3);
  assert.equal(globe[0].title, "Northwind Robotics Closes $18 Million Series A to Scale Warehouse Automation");
  assert.deepEqual(globe.map((item) => passesRaisePrefilter(item)), [true, false, false]);
  const pr = rssItems(await fixture("prnewswire"));
  assert.deepEqual(pr.map((item) => passesRaisePrefilter(item)), [true, true, false]); // fund close passes the prefilter; the LLM/rules reject it later
  const beta = rssItems(await fixture("betakit"));
  assert.deepEqual(beta.map((item) => passesRaisePrefilter(item)), [true, true, false]);
  const alley = rssItems(await fixture("alleywatch"));
  assert.deepEqual(alley.map((item) => passesRaisePrefilter(item)), [true, false]);
  const fin = rssItems(await fixture("finsmes"));
  assert.deepEqual(fin.map((item) => passesRaisePrefilter(item)), [true, true, false]);
  assert.equal(passesRaisePrefilter({ title: "Acme raises awareness", description: "" }), false);
  assert.equal(passesRaisePrefilter({ title: "Acme secures funding", description: "from investors" }), false);
});

test("headline rules (no LLM) turn clear raises into raises and reject funds and non-raises", async () => {
  const globe = rssItems(await fixture("globenewswire"));
  const first = await headlineToRaise(globe[0], "https://feed/globe", rulesOnly, now);
  assert.equal(first.via, "rules");
  assert.equal(first.raise?.companyName, "Northwind Robotics");
  assert.equal(first.raise?.amountUsd, 18_000_000);
  assert.equal(first.raise?.roundType, "series_a");
  const skipped = await headlineToRaise(globe[1], "https://feed/globe", rulesOnly, now);
  assert.equal(skipped.raise, null);
  assert.equal(skipped.prefiltered, true);
  const pr = rssItems(await fixture("prnewswire"));
  assert.equal((await headlineToRaise(pr[0], "https://feed/pr", rulesOnly, now)).raise?.companyName, "Lumen Health");
  const fund = await headlineToRaise(pr[1], "https://feed/pr", rulesOnly, now);
  assert.equal(fund.raise, null, "a venture fund close is not a startup round");
  assert.equal(fund.prefiltered, undefined);
  const alley = rssItems(await fixture("alleywatch"));
  assert.equal((await headlineToRaise(alley[0], "https://feed/alley", rulesOnly, now)).raise?.companyName, "Cinder Pay");
});

test("CAD amounts are converted and stories seen in two feeds are judged once", async () => {
  const beta = rssItems(await fixture("betakit"));
  const cad = await headlineToRaise({ ...beta[0], title: "Maple Ledger raises C$12M Series A" }, "https://feed/beta", rulesOnly, now);
  assert.equal(cad.raise?.amountUsd, 8_640_000);
  const globe = rssItems(await fixture("globenewswire"));
  const fin = rssItems(await fixture("finsmes"));
  const seen = new Set<string>();
  assert.equal(dedupeItems(globe, seen).length, 3);
  const second = dedupeItems(fin, seen);
  assert.equal(second.length, 2, "the Northwind headline already came from GlobeNewswire");
  assert.ok(!second.some((item) => /Northwind/.test(item.title)));
});

test("one broken news feed warns, all broken feeds fail the run", () => {
  const base: RunCounters = { llmConfigured: false, llmCalls: 0, llmErrors: {}, sources: { news: { seen: 20, kept: 3 } } };
  const some = checkHealth({ ...base, newsFeeds: [{ name: "BetaKit", seen: 0, passedPrefilter: 0, error: "HTTP 503" }, { name: "TechCrunch", seen: 20, passedPrefilter: 5 }] });
  assert.deepEqual(some.failures, []);
  assert.ok(some.warnings.some((line) => /BetaKit.*503/.test(line)));
  const all = checkHealth({ ...base, sources: { news: { seen: 0, kept: 0, error: "all 2 news feeds failed" } }, newsFeeds: [{ name: "A", seen: 0, passedPrefilter: 0, error: "x" }, { name: "B", seen: 0, passedPrefilter: 0, error: "y" }] });
  assert.equal(all.failures.length, 1);
  const capped = checkHealth({ ...base, newsLlmCapped: 7 });
  assert.ok(capped.warnings.some((line) => /LLM cap/.test(line)));
  assert.match(renderReport({ runKey: "k", health: some, counters: { ...base, newsFeeds: [{ name: "BetaKit", seen: 2, passedPrefilter: 1 }] }, audit: [], costUsd: 0 }), /\| BetaKit \| 2 \| 1 \| ok \|/);
});

// ------------------------------------------------------------------ Aviato

const aviatoPayload = { fundingRounds: [
  { announcedOn: "2026-12-07", moneyRaised: 17_500_000, stage: "Series A", name: "Northwind Series A" },
  { announcedOn: "2025-06-01", moneyRaised: 3_000_000, stage: "Seed", name: "Northwind Seed" },
] };

test("Aviato rounds confirm on stage or amount within 45 days, conflict with correction, or are not found", () => {
  const rounds = parseFundingRounds(aviatoPayload);
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].round, "series_a");
  assert.deepEqual(parseFundingRounds({ fundingRounds: [{ announcedOn: "bad" }] }), []);
  assert.deepEqual(parseFundingRounds({}), []);
  assert.equal(confirmAgainstRounds(raise(), rounds).status, "confirmed");
  // amount within 25% and unknown stage still confirms, and fills the stage
  const byAmount = confirmAgainstRounds(raise({ roundType: "unknown", roundInferred: true, amountUsd: 16_000_000 }), rounds);
  assert.equal(byAmount.status, "confirmed");
  assert.equal(byAmount.patch.roundType, "series_a");
  // wrong stage and amount: conflict, Aviato wins
  const conflict = confirmAgainstRounds(raise({ roundType: "series_b", amountUsd: 40_000_000 }), rounds);
  assert.equal(conflict.status, "conflicting");
  assert.equal(conflict.patch.roundType, "series_a");
  assert.equal(conflict.patch.amountUsd, 17_500_000);
  assert.equal(conflict.corrections.length, 2);
  // round outside the +-45 day window
  assert.equal(confirmAgainstRounds(raise({ announcedOn: "2026-10-01" }), rounds).status, "not_found");
  assert.equal(confirmAgainstRounds(raise(), []).status, "not_found");
});

test("Aviato is off by default, caps calls per run, skips raises already checked, and respects the monthly cap", async () => {
  assert.equal(aviatoConfigFromEnv({}).enabled, false);
  assert.deepEqual(aviatoConfigFromEnv({ AVIATO_CONFIRM: "on", AVIATO_MAX_PER_RUN: "3" }), { enabled: true, maxPerRun: 3 });
  assert.equal(aviatoConfigFromEnv({ AVIATO_CONFIRM: "on" }).maxPerRun, 10);
  assert.equal(TREG_STEPS[AVIATO_ENDPOINT].usdPerCall, 0.01);
  assert.equal(TREG_STEPS["blitzapi.companies.enrich"].usdPerCall, 0.001);

  const urls: string[] = [];
  const fetcher = (async (input: URL | string) => {
    urls.push(String(input));
    return new Response(JSON.stringify(aviatoPayload), { headers: { "x-treg-cost-micro": "10000", "content-type": "application/json" } });
  }) as typeof fetch;
  const config = tregConfigFromEnv({ TREG_TOKEN: "tok", TREG_MONTHLY_CAP_USD: "5" })!;
  const deps = (opening = 0): TregDeps => ({ config, ledger: memorySpendLedger({ treg: opening }), fetcher });
  const batch = [raise({ companyDomain: "a.example" }), raise({ companyDomain: "b.example" }), raise({ companyDomain: "c.example" }),
    raise({ companyDomain: null, companyName: "No Domain" }), raise({ companyDomain: "done.example" })];
  const stored = [{ companyDomain: "done.example", announcedOn: "2026-12-05", confirmStatus: "not_found" }, { companyDomain: "a.example", announcedOn: "2026-12-01", confirmStatus: null }];
  assert.equal(eligibleForConfirm(batch, stored).length, 3);

  const off = await confirmRaises(batch, stored, { enabled: false, maxPerRun: 10 }, () => deps(), now);
  assert.equal(off.checked, 0);
  assert.equal(urls.length, 0);

  const report = await confirmRaises(batch, stored, { enabled: true, maxPerRun: 2 }, () => deps(), now);
  assert.equal(report.checked, 2);
  assert.equal(report.skippedByCap, 1);
  assert.equal(report.confirmed, 2);
  assert.equal(urls.length, 2);
  const url = new URL(urls[0]);
  assert.match(url.pathname, /\/call\/aviato\.companies\.funding_rounds$/);
  assert.equal(url.searchParams.get("website"), "a.example");
  assert.equal(url.searchParams.get("perPage"), "5");
  assert.equal(url.searchParams.get("page"), "0");
  assert.equal(batch[0].confirmStatus, "confirmed");
  assert.equal(batch[0].confirmedBy, "aviato");
  assert.equal(batch[3].confirmStatus, undefined, "no domain, never called");
  assert.equal(batch[4].confirmStatus, undefined, "already checked in storage");

  const capped = await confirmRaises([raise({ companyDomain: "z.example" })], [], { enabled: true, maxPerRun: 10 }, () => deps(4.995), now);
  assert.equal(capped.checked, 0);
  assert.equal(capped.skippedByCap, 1);
});

test("a conflicting Aviato round corrects the raise and is flagged; not_found never drops it", async () => {
  const fetcher = (async (input: URL | string) => {
    const site = new URL(String(input)).searchParams.get("website");
    const body = site === "conflict.example" ? aviatoPayload : { fundingRounds: [] };
    return new Response(JSON.stringify(body), { headers: { "x-treg-cost-micro": "10000" } });
  }) as typeof fetch;
  const deps = (): TregDeps => ({ config: tregConfigFromEnv({ TREG_TOKEN: "tok" })!, ledger: memorySpendLedger(), fetcher });
  const conflicting = raise({ companyDomain: "conflict.example", roundType: "series_c", amountUsd: 90_000_000 });
  const missing = raise({ companyDomain: "missing.example" });
  const report = await confirmRaises([conflicting, missing], [], { enabled: true, maxPerRun: 10 }, deps, now);
  assert.equal(report.conflicting, 1);
  assert.equal(report.notFound, 1);
  assert.equal(conflicting.roundType, "series_a");
  assert.equal(conflicting.amountUsd, 17_500_000);
  assert.match(report.corrected[0], /conflict\.example.*round series_c -> series_a/);
  assert.equal(missing.confirmStatus, "not_found");
  assert.equal(missing.roundType, "series_a", "untouched");
  const health = checkHealth({ llmConfigured: false, llmCalls: 0, llmErrors: {}, sources: {}, aviato: { enabled: true, eligible: 2, checked: 2, confirmed: 0, conflicting: 1, notFound: 1, corrected: report.corrected, skippedByCap: 0, errors: 0 } });
  assert.ok(health.warnings.some((line) => /Aviato: 1 raises conflict/.test(line)));
});

test("confirmation fields are stored, survive a later merge, and appear in listRecentRaises", async (t) => {
  assert.ok(RADAR_UPGRADE_COLUMNS.every((item) => /^ALTER TABLE/.test(item.ddl)));
  const migration = await readFile("drizzle/0017_radar_confirm_reposts.sql", "utf8");
  for (const item of RADAR_UPGRADE_COLUMNS) assert.ok(migration.includes(item.ddl), item.ddl);
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "confirm" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS companies (id TEXT, domain TEXT, stage TEXT, latest_funding_label TEXT, latest_funding_date TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS jobs (id TEXT, company_id TEXT, title TEXT, status TEXT, posting_kind TEXT)"),
  ]);
  await persistRaises(db, [raise({ confirmedBy: "aviato", confirmedAt: "2026-12-10", confirmStatus: "confirmed" })], "2026-12-10T00:00:00Z");
  // A later Form D filing for the same round must not erase the confirmation or overwrite the confirmed amount.
  await persistRaises(db, [raise({ sourceKind: "form_d", amountUsd: 25_000_000, announcedOn: "2026-12-08" })], "2026-12-11T00:00:00Z");
  const [row] = await listRecentRaises(db, { days: 30, limit: 10, offset: 0, now });
  assert.equal(row.confirm_status, "confirmed");
  assert.equal(row.confirmed_by, "aviato");
  assert.equal(row.confirmed_at, "2026-12-10");
  assert.equal(row.amount_usd, 18_000_000);
  // unconfirmed raises list null
  await persistRaises(db, [raise({ companyName: "Plain Co", companyDomain: null, amountUsd: 2_000_000, roundType: "seed" })], "2026-12-11T00:00:00Z");
  const all = await listRecentRaises(db, { days: 30, limit: 10, offset: 0, now });
  assert.equal(all.find((item) => item.company_name === "Plain Co")?.confirm_status, null);
  assert.equal(validateRaise({ ...raise(), confirmStatus: "bogus" }), "confirmStatus");
  assert.equal((validateRaise({ ...raise(), confirmStatus: "confirmed", confirmedBy: "aviato", confirmedAt: "2026-12-10" }) as RaiseRecord).confirmStatus, "confirmed");

  // linkedin_postings.reposted column exists and sticks once set
  await persistLinkedInPostings(db, [{ jobId: "9", companyDomain: "plain.example", companyName: "Plain", title: "Engineer", location: "Remote", postedOn: "2026-12-01", url: "https://www.linkedin.com/jobs/view/9", reposted: true }], "2026-12-05T00:00:00Z");
  await persistLinkedInPostings(db, [{ jobId: "9", companyDomain: "plain.example", companyName: "Plain", title: "Engineer", location: "Remote", postedOn: "2026-12-01", url: "https://www.linkedin.com/jobs/view/9", reposted: false }], "2026-12-12T00:00:00Z");
  const stored = await db.prepare("SELECT reposted, first_seen_at, last_seen_at FROM linkedin_postings WHERE job_id='9'").first<{ reposted: number; last_seen_at: string }>();
  assert.equal(stored?.reposted, 1);
  assert.equal(stored?.last_seen_at, "2026-12-12T00:00:00Z");
});

// --------------------------------------------------------------- Headcount

test("headcount provider defaults to ScrapeCreators; Blitz parses fixture payloads", () => {
  assert.equal(headcountProviderFromEnv({}), "scrapecreators");
  assert.equal(headcountProviderFromEnv({ HEADCOUNT_PROVIDER: "other" }), "scrapecreators");
  assert.equal(headcountProviderFromEnv({ HEADCOUNT_PROVIDER: " Blitz " }), "blitz");
  const hit = parseBlitzCompany({ found: true, company: { name: "Acme", website: "https://acme.example", employees_on_linkedin: 42, hq: { country_code: "us" } } }, "https://www.linkedin.com/company/acme");
  assert.deepEqual(hit, { employeeCount: 42, linkedinUrl: "https://www.linkedin.com/company/acme", name: "Acme", website: "https://acme.example", country: "US" });
  assert.equal(parseBlitzCompany({ found: false }, "https://www.linkedin.com/company/acme"), null);
  assert.equal(parseBlitzCompany({ found: true, company: { employees_on_linkedin: null } }, "x"), null);
  assert.equal(parseBlitzCompany({ found: true, company: { employees_on_linkedin: 0 } }, "x")?.employeeCount, 0);
  assert.equal(parseScrapeCreatorsCompany({ success: true, employeeCount: 42, name: "Acme", url: "u" })?.employeeCount, 42);
});

// ---------------------------------------------------------------- Reposts

test("LinkedIn cards parse the Reposted label and keep posted_on", () => {
  const rows = parseLinkedInJobs({ rows: [
    { job_id: "1", company: "Acme", title: "Founding Engineer", location: "Remote", posted: "Reposted 2 weeks ago", posted_on: "2026-11-29", url: "https://www.linkedin.com/jobs/view/1?x=1" },
    { job_id: "2", company: "Acme", title: "Designer", location: "Remote", posted: "2 weeks ago", posted_on: "2026-11-29", url: "https://www.linkedin.com/jobs/view/2" },
    { job_id: "3", company: "Acme", title: "PM", location: "Remote", posted: "REPOSTED 3 days ago", url: "https://www.linkedin.com/jobs/view/3" },
    { job_id: "4", company: "Acme", title: "Ops", location: "Remote", url: "https://www.linkedin.com/jobs/view/4" },
  ] });
  assert.deepEqual(rows.map((row) => row.reposted), [true, false, true, false]);
  assert.equal(rows[0].postedOn, "2026-11-29");
  assert.equal(rows[2].postedOn, null);
});

const li = (jobId: string, title: string, firstSeenAt: string, lastSeenAt: string, extra: Partial<LinkedInRepostRow> = {}): LinkedInRepostRow => ({
  jobId, companyDomain: "acme.example", title, location: "Remote", url: `https://www.linkedin.com/jobs/view/${jobId}`, postedOn: null, firstSeenAt, lastSeenAt, reposted: false, ...extra,
});

test("same role under a new LinkedIn job id counts, other offices and old gaps do not", () => {
  const rows = [
    li("1", "Founding Engineer", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    li("2", "Founding Engineer", "2026-10-20T00:00:00Z", "2026-12-10T00:00:00Z"), // new id 19 days after the last sighting
    li("3", "Account Executive (NYC)", "2026-10-01T00:00:00Z", "2026-12-10T00:00:00Z", { location: "New York, NY" }),
    li("4", "Account Executive (SF)", "2026-10-15T00:00:00Z", "2026-12-10T00:00:00Z", { location: "San Francisco, CA" }), // a different office, still listed together
    li("5", "Designer", "2026-06-01T00:00:00Z", "2026-06-20T00:00:00Z"),
    li("6", "Designer", "2026-11-20T00:00:00Z", "2026-12-10T00:00:00Z"), // 5 months later
    li("7", "Data Engineer", "2026-11-01T00:00:00Z", "2026-12-10T00:00:00Z"),
    li("8", "Data Engineer", "2026-11-25T00:00:00Z", "2026-12-10T00:00:00Z"), // still listed, same location
  ];
  const found = findLinkedInReposts(rows, now);
  assert.deepEqual(found.map((item) => item.jobId).sort(), ["2", "8"]);
  const two = found.find((item) => item.jobId === "2")!;
  assert.equal(two.kind, "new_id");
  assert.equal(two.previousJobId, "1");
  assert.equal(two.gapDays, 19);
  assert.equal(found.find((item) => item.jobId === "8")!.gapDays! < 0, true);
});

test("a Reposted label counts once even when history also shows a new id", () => {
  const rows = [
    li("1", "Founding Engineer", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    li("2", "Founding Engineer", "2026-10-20T00:00:00Z", "2026-12-10T00:00:00Z", { reposted: 1 }),
    li("3", "Product Manager", "2026-11-20T00:00:00Z", "2026-12-10T00:00:00Z", { reposted: true, postedOn: "2026-11-18" }),
  ];
  const found = findLinkedInReposts(rows, now);
  assert.equal(found.length, 2);
  assert.equal(found.find((item) => item.jobId === "2")!.alsoFlagged, true);
  assert.equal(found.find((item) => item.jobId === "3")!.kind, "flagged");
});

test("LinkedIn reposts feed the ghost tracker's repost component with receipts", () => {
  const jobs: GhostJob[] = ["a", "b", "c"].map((id) => ({ id, title: `Role ${id}`, url: `https://boards.example/${id}`, status: "open", firstSeenAt: "2026-12-01T00:00:00Z", closedAt: null }));
  const baseline = ghostTracker(jobs, [], now);
  const reposts = findLinkedInReposts([
    li("1", "Founding Engineer", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    li("2", "Founding Engineer", "2026-10-20T00:00:00Z", "2026-12-10T00:00:00Z", { reposted: true }),
  ], now);
  const withLinkedIn = ghostTracker(jobs, [], now, reposts);
  assert.ok(withLinkedIn.score! > baseline.score!);
  const receipt = withLinkedIn.receipts.find((item) => item.metric === "linkedin_reposts_180_days")!;
  assert.equal(receipt.value, 1);
  assert.deepEqual(receipt.examples, ["https://www.linkedin.com/jobs/view/2"]);
  assert.equal(receipt.items![0].previous_job_id, "1");
  assert.equal(baseline.receipts.some((item) => item.metric === "linkedin_reposts_180_days"), false);
});

test("repost check adds LinkedIn reposts with receipts and counts them toward the verdict", () => {
  const jobs = ["a", "b", "c"].map((id) => ({ id, companyDomain: "acme.example", title: `Role ${id}`, status: "verified_open", firstSeenAt: "2026-09-01T00:00:00Z", closedAt: null, url: `https://boards.example/${id}` }));
  const headcount = [{ companyDomain: "acme.example", observedOn: "2026-09-01", employeeCount: 50 }, { companyDomain: "acme.example", observedOn: "2026-12-01", employeeCount: 50 }];
  const linkedin = [
    li("1", "Founding Engineer", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    li("2", "Founding Engineer", "2026-10-20T00:00:00Z", "2026-12-10T00:00:00Z", { reposted: true }),
    li("3", "Product Manager", "2026-11-20T00:00:00Z", "2026-12-10T00:00:00Z", { reposted: true }),
  ];
  const without = repostReport(jobs, [], headcount, now);
  assert.equal(without.companies[0].verdict, "consistent");
  const report = repostReport(jobs, [], headcount, now, { linkedin });
  const company = report.companies[0];
  assert.equal(company.reposts, 0);
  assert.equal(company.linkedinReposts, 2);
  assert.equal(company.verdict, "reposting_while_flat");
  assert.ok(company.receipts.some((line) => /2 LinkedIn reposts.*2 labelled "Reposted"/.test(line)));
  assert.ok(company.receipts.some((line) => /job 2 first seen 2026-10-20.*same role as job 1.*https:\/\/www\.linkedin\.com\/jobs\/view\/2/.test(line)));
  assert.equal(report.totals.linkedinReposts, 2);
});

test("a story that the AI could not judge is kept for the next run, not counted as a no", async () => {
  const noMoney = { config: llmConfigFromEnv({ LLM_API_KEY: "k", LLM_MONTHLY_BUDGET_USD: "0" }), cache: memoryLlmCache(), ledger: { spentThisMonth: async () => 1, spentTotal: async () => 1, totalCapUsd: 5, spentOnProvider: async () => 0, record: async () => {} } } as unknown as LlmDeps;
  const item = { title: "Northwind raises $5M seed round", link: "https://news.test/northwind", pubDate: "", description: "" };
  assert.equal((await headlineToRaise(item, item.link, noMoney, new Date())).unanswered, true);
  assert.equal((await headlineToRaise(item, item.link, { ...noMoney, config: null }, new Date())).unanswered, false, "rules only: nothing to ask later");
});
