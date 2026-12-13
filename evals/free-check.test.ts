import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { CAMOFOX_ENDPOINTS, CamofoxDriver, camofoxConfigFromEnv } from "../lib/radar/free-check/camofox";
import { FetchDriver, RobotsDisallowed, RobotsGuardedDriver, createDriver, type PageDriver, type PageResult } from "../lib/radar/free-check/driver";
import { Ledger, assessReliability } from "../lib/radar/free-check/ledger";
import { readLinkedInCompany } from "../lib/radar/free-check/linkedin-public";
import { compareMention, isShortOrCommonName, sameCompanyName, textNamesCompany } from "../lib/radar/free-check/match";
import { checkNews, checkSec, checkSite, googleNewsHits, judgeNews, secSearchUrl, type SourceDeps } from "../lib/radar/free-check/raise-sources";
import { renderFreeCheckReport } from "../lib/radar/free-check/report";
import { eligibleRaises, freeCheckConfigFromEnv, headcountTargets, runFreeCheck, shouldFallbackToPaid, type CheckCompany, type StoredRaise } from "../lib/radar/free-check/run";
import { FREE_CHECK_SCHEMA_STATEMENTS } from "../lib/radar/free-check/schema-sql";
import { freeCheckHistory, persistConfirmations, persistFreeCheckLedger, persistHeadcount, persistRaises } from "../lib/radar/store";
import { IMPORT_KINDS } from "../lib/radar/import";

const now = new Date("2026-12-13T00:00:00Z");
const raise = (overrides: Partial<StoredRaise> = {}): StoredRaise => ({
  id: "r1", companyName: "Northwind Robotics", companyDomain: "northwind.example", roundType: "series_a", roundInferred: false,
  amountUsd: 18_000_000, announcedOn: "2026-12-09", sourceUrl: "https://www.globenewswire.com/news/northwind", sourceKind: "news",
  region: "CA", confirmStatus: null, country: "US", ...overrides,
});

// ------------------------------------------------------------------ fixtures
const efts = (hits: Array<{ name: string; filed: string; adsh?: string; states?: string[] }>) => JSON.stringify({
  hits: { total: { value: hits.length }, hits: hits.map((hit, index) => ({
    _id: `${hit.adsh || `0001234567-26-00000${index + 1}`}:primary_doc.xml`,
    _source: { form: "D", adsh: hit.adsh || `0001234567-26-00000${index + 1}`, ciks: ["0001999888"], display_names: [`${hit.name}  (CIK 0001999888)`], file_date: hit.filed, biz_states: hit.states || ["CA"] },
  })) },
});
const rssItem = (title: string, pubDate: string, publisher: string, host: string) =>
  `<item><title>${title} - ${publisher}</title><link>https://news.google.com/rss/articles/${encodeURIComponent(title.slice(0, 12))}</link><pubDate>${pubDate}</pubDate><source url="https://${host}">${publisher}</source></item>`;
const rss = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>q</title>${items.join("")}</channel></rss>`;
const NEWS_OTHER = rss(
  rssItem("Northwind Robotics raises $17.5M Series A led by Acme Ventures", "Wed, 09 Dec 2026 15:00:00 GMT", "TechCrunch", "techcrunch.com"),
  rssItem("Northwind Robotics Closes $18 Million Series A to Scale Warehouse Automation", "Wed, 09 Dec 2026 12:00:00 GMT", "GlobeNewswire", "www.globenewswire.com"),
);
const PRESS_PAGE = `<html><head><title>Newsroom | Northwind Robotics</title></head><body><h1>News</h1>
  <p>Northwind Robotics announces $18M Series A funding round to scale warehouse automation. Read more.</p>
  <p>We opened a new office in Reno.</p></body></html>`;
const linkedinPage = (title: string, body: string, head = "") => `<html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;
const LI_EXACT = linkedinPage("Northwind Robotics | LinkedIn", `<h1>Northwind Robotics</h1><p>Robotics &middot; 51-200 employees</p><a>View all 1,234 employees</a><p>Company size 51-200 employees</p>`);
const LI_RANGE = linkedinPage("Northwind Robotics | LinkedIn", `<h1>Northwind Robotics</h1><dt>Company size</dt><dd>51-200 employees</dd>`);
const LI_JSONLD = linkedinPage("Northwind Robotics | LinkedIn", `<h1>Northwind Robotics</h1>`, `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Northwind Robotics","numberOfEmployees":{"@type":"QuantitativeValue","value":412}}</script>`);
const LI_AUTHWALL = linkedinPage("Sign Up | LinkedIn", `<p>Join LinkedIn to see who you already know at Northwind Robotics</p>`);
const LI_OTHER_CO = linkedinPage("Northwind Traders | LinkedIn", `<a>View all 90,000 employees</a>`);
const page = (html: string, over: Partial<PageResult> = {}): PageResult => ({ status: 200, finalUrl: "https://www.linkedin.com/company/northwind", html, text: html.replace(/<[^>]+>/g, " ").replace(/&middot;/g, ".").replace(/\s+/g, " "), ...over });

type Route = { match: RegExp; status?: number; body: string; type?: string };
function mockFetch(routes: Route[], log: Array<{ url: string; init?: RequestInit }> = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof URL ? input.href : typeof input === "string" ? input : (input as Request).url);
    log.push({ url, init });
    const route = routes.find((item) => item.match.test(url));
    if (!route) return new Response("not found", { status: 404 });
    return new Response(route.body, { status: route.status ?? 200, headers: { "content-type": route.type || "text/plain" } });
  }) as typeof fetch;
}
const noSleep = async () => undefined;
const staticDriver = (pages: Record<string, PageResult | Error>): PageDriver => ({
  name: "static",
  async get(url) {
    const hit = pages[url];
    if (hit instanceof Error) throw hit;
    return hit || { status: 404, finalUrl: url, html: "", text: "" };
  },
});
const deps = (over: Partial<SourceDeps> = {}): SourceDeps => ({ fetcher: mockFetch([]), driver: staticDriver({}), secUserAgent: "OH-SHI test@example.com", sleep: noSleep, ...over });

// ------------------------------------------------------------------ matching
test("names must match as a whole phrase, and short or common names need a second signal", () => {
  assert.equal(textNamesCompany("Northwind Robotics raises $18M", "Northwind Robotics, Inc."), true);
  assert.equal(textNamesCompany("Northwind Robotics Inc. raises $18M", "Northwind Robotics"), true);
  assert.equal(textNamesCompany("Northwind raises $18M", "Northwind Robotics"), false);
  assert.equal(textNamesCompany("Mossy Labs raises $5M", "Moss"), false);
  assert.equal(textNamesCompany("Moss raises $5M seed", "Moss"), true);
  assert.equal(textNamesCompany("Northwind Traders raises", "Northwind Robotics"), false);
  assert.equal(sameCompanyName("NORTHWIND ROBOTICS, INC.", "Northwind Robotics"), true);
  assert.equal(sameCompanyName("Northwind Robotics Holdings II", "Northwind Robotics"), false);
  assert.equal(isShortOrCommonName("Moss"), true);
  assert.equal(isShortOrCommonName("Mercury"), true);
  assert.equal(isShortOrCommonName("Northwind Robotics"), false);
  assert.equal(isShortOrCommonName("Hexagonal"), false);
  const ours = { roundType: "series_a" as const, roundInferred: false, amountUsd: 18_000_000 };
  assert.equal(compareMention(ours, { round: "series_a", amountUsd: null }), "match");
  assert.equal(compareMention(ours, { round: "unknown", amountUsd: 17_000_000 }), "match");
  assert.equal(compareMention(ours, { round: "series_b", amountUsd: 40_000_000 }), "mismatch");
  assert.equal(compareMention(ours, { round: "unknown", amountUsd: null }), "unknown");
  assert.equal(compareMention({ ...ours, roundInferred: true }, { round: "series_b", amountUsd: null }), "unknown", "an inferred round is not compared");
});

// ----------------------------------------------------------------------- SEC
test("SEC: a Form D from the exact entity within 60 days confirms, with the filing as receipt", async () => {
  const log: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = mockFetch([{ match: /efts\.sec\.gov/, body: efts([{ name: "Northwind Robotics, Inc.", filed: "2026-12-02" }, { name: "Northwind Robotics Holdings II", filed: "2026-12-03" }]), type: "application/json" }], log);
  const verdict = await checkSec(raise(), deps({ fetcher }));
  assert.equal(verdict.status, "confirmed");
  assert.equal(verdict.by, "free:sec");
  assert.equal(verdict.method, "raise:sec");
  assert.match(verdict.receipt!, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1999888\/000123456726000001\/primary_doc\.xml$/);
  const request = log[0];
  assert.match(request.url, /q=%22Northwind%20Robotics%22/);
  assert.match(request.url, /forms=D&dateRange=custom&startdt=2026-10-10&enddt=2027-02-07/);
  assert.equal((request.init?.headers as Record<string, string>)["User-Agent"], "OH-SHI test@example.com");
  assert.match(secSearchUrl("Acme", "2026-12-09"), /startdt=2026-10-10/);
});

test("SEC: no match, wrong entity, out-of-window and refusals are told apart", async () => {
  const json = (body: string, status = 200) => mockFetch([{ match: /efts/, body, status, type: "application/json" }]);
  assert.equal((await checkSec(raise(), deps({ fetcher: json(efts([])) }))).outcome, "answered");
  assert.equal((await checkSec(raise(), deps({ fetcher: json(efts([{ name: "Northwind Traders", filed: "2026-12-02" }])) }))).status, null);
  assert.equal((await checkSec(raise(), deps({ fetcher: json(efts([{ name: "Northwind Robotics", filed: "2026-06-02" }])) }))).status, null);
  assert.equal((await checkSec(raise(), deps({ fetcher: json("denied", 403) }))).outcome, "blocked");
  assert.equal((await checkSec(raise(), deps({ fetcher: json("oops", 500) }))).outcome, "error");
  assert.equal((await checkSec(raise(), deps({ secUserAgent: null }))).outcome, "error");
  // A short/common name needs a matching state or amount; a bare name match is not enough.
  const moss = raise({ companyName: "Moss", companyDomain: "moss.example", region: "TX" });
  const elsewhere = json(efts([{ name: "Moss, Inc.", filed: "2026-12-02", states: ["CA"] }]));
  assert.equal((await checkSec(moss, deps({ fetcher: elsewhere }))).status, null);
  const sameState = json(efts([{ name: "Moss, Inc.", filed: "2026-12-02", states: ["TX"] }]));
  assert.equal((await checkSec(moss, deps({ fetcher: sameState }))).status, "confirmed");
});

// ---------------------------------------------------------------------- news
test("News: an independent headline naming the company with a matching round or amount confirms", async () => {
  const hits = googleNewsHits(NEWS_OTHER);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].publisher, "TechCrunch");
  assert.equal(hits[0].publisherHost, "techcrunch.com");
  const verdict = judgeNews(raise(), hits);
  assert.equal(verdict.status, "confirmed");
  assert.equal(verdict.by, "free:news");
  assert.match(verdict.receipt!, /^https:\/\/news\.google\.com\//);
  assert.match(verdict.detail, /TechCrunch/);
  // The original source (globenewswire) does not confirm itself.
  const onlyOriginal = googleNewsHits(rss(rssItem("Northwind Robotics Closes $18 Million Series A", "Wed, 09 Dec 2026 12:00:00 GMT", "GlobeNewswire", "www.globenewswire.com")));
  assert.equal(judgeNews(raise(), onlyOriginal).status, null);
});

test("News: wrong company, stale date, different round conflict, short names", async () => {
  const items = (...parts: string[]) => googleNewsHits(rss(...parts));
  const techcrunch = (title: string, date = "Wed, 09 Dec 2026 15:00:00 GMT") => rssItem(title, date, "TechCrunch", "techcrunch.com");
  assert.equal(judgeNews(raise(), items(techcrunch("Northwind Traders raises $18M Series A"))).status, null, "different company");
  assert.equal(judgeNews(raise(), items(techcrunch("Northwind Robotics raises $18M Series A", "Mon, 09 Mar 2026 15:00:00 GMT"))).status, null, "months away");
  assert.equal(judgeNews(raise(), items(techcrunch("Northwind Robotics wins award"))).status, null, "no funding words");
  const conflict = judgeNews(raise(), items(techcrunch("Northwind Robotics raises $60M Series B")));
  assert.equal(conflict.status, "conflicting");
  assert.match(conflict.detail, /series_b/);
  // "Moss" with only a round label is not enough; the amount must agree.
  const moss = raise({ companyName: "Moss", companyDomain: "moss.example" });
  assert.equal(judgeNews(moss, items(techcrunch("Moss raises Series A for fleet software"))).status, null);
  assert.equal(judgeNews(moss, items(techcrunch("Moss raises $18M Series A for fleet software"))).status, "confirmed");
  assert.equal(judgeNews(moss, items(techcrunch("Moss raises $60M Series B"))).status, null, "short names never conflict");
});

test("News: fetch path, refusals and non-RSS bodies", async () => {
  const log: Array<{ url: string; init?: RequestInit }> = [];
  const ok = await checkNews(raise(), deps({ fetcher: mockFetch([{ match: /news\.google\.com/, body: NEWS_OTHER, type: "application/rss+xml" }], log) }));
  assert.equal(ok.status, "confirmed");
  assert.match(log[0].url, /q=%22Northwind%20Robotics%22\+\(raises\+OR\+funding\+OR\+Series\)\+when:60d&hl=en-US&gl=US&ceid=US:en$/);
  assert.equal((await checkNews(raise(), deps({ fetcher: mockFetch([{ match: /google/, body: "slow down", status: 429 }]) }))).outcome, "blocked");
  assert.equal((await checkNews(raise(), deps({ fetcher: mockFetch([{ match: /google/, body: "<html>consent</html>" }]) }))).outcome, "blocked");
});

// ---------------------------------------------------------------------- site
test("Site: a press page that mentions the round and amount confirms; no mention is not a conflict", async () => {
  const driver = staticDriver({
    "https://northwind.example/": { status: 200, finalUrl: "https://northwind.example/", html: "<p>We build robots.</p>", text: "We build robots." },
    "https://northwind.example/news": { status: 200, finalUrl: "https://northwind.example/news", html: PRESS_PAGE, text: PRESS_PAGE.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") },
  });
  const verdict = await checkSite(raise(), deps({ driver }));
  assert.equal(verdict.status, "confirmed");
  assert.equal(verdict.by, "free:site");
  assert.equal(verdict.receipt, "https://northwind.example/news");
  const older = staticDriver({ "https://northwind.example/blog": { status: 200, finalUrl: "https://northwind.example/blog", html: "", text: "We raised a $4M seed round in 2023. Thanks to our investors." } });
  const noMatch = await checkSite(raise(), deps({ driver: older }));
  assert.equal(noMatch.status, null);
  assert.equal(noMatch.outcome, "answered");
  const walled = staticDriver({ "https://northwind.example/": { status: 403, finalUrl: "https://northwind.example/", html: "", text: "Just a moment..." } });
  assert.equal((await checkSite(raise(), deps({ driver: walled }))).outcome, "blocked");
  assert.equal((await checkSite(raise({ companyDomain: null }), deps())).outcome, "error");
});

// ------------------------------------------------------------------ LinkedIn
test("LinkedIn public page: exact counts, JSON-LD, ranges, authwalls, wrong company", () => {
  const company = { name: "Northwind Robotics", domain: "northwind.example" };
  const exact = readLinkedInCompany(page(LI_EXACT), company);
  assert.deepEqual(exact.kind === "exact" && exact.count, 1234, "View all N employees wins over the 51-200 bucket");
  const ld = readLinkedInCompany(page(LI_JSONLD), company);
  assert.equal(ld.kind === "exact" && ld.count, 412);
  const range = readLinkedInCompany(page(LI_RANGE), company);
  assert.equal(range.kind, "range");
  assert.equal(range.kind === "range" && range.low, 51);
  assert.equal(range.kind === "range" && range.high, 200);
  const open = readLinkedInCompany(page(linkedinPage("Northwind Robotics | LinkedIn", "<p>Company size 10,001+ employees</p>")), company);
  assert.equal(open.kind === "range" && open.low, 10001);
  assert.equal(open.kind === "range" && open.high, null);
  assert.equal(readLinkedInCompany(page(LI_AUTHWALL), company).kind, "blocked");
  assert.equal(readLinkedInCompany(page(LI_EXACT, { finalUrl: "https://www.linkedin.com/authwall?trk=x" }), company).kind, "blocked");
  assert.equal(readLinkedInCompany(page(LI_EXACT, { status: 999 }), company).kind, "blocked");
  assert.equal(readLinkedInCompany(page(linkedinPage("Security Verification | LinkedIn", "<p>Let's do a quick security check</p>")), company).kind, "blocked");
  assert.equal(readLinkedInCompany(page(LI_OTHER_CO, { finalUrl: "https://www.linkedin.com/company/northwind-traders" }), company).kind, "mismatch");
  assert.equal(readLinkedInCompany(page(linkedinPage("Northwind Robotics | LinkedIn", "<h1>Northwind Robotics</h1>")), company).kind, "none");
});

// ------------------------------------------------------------------- drivers
test("fetch driver sends a polite UA and robots.txt can stop a fetch, except exempt hosts", async () => {
  const log: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = mockFetch([
    { match: /robots\.txt/, body: "User-agent: *\nDisallow: /private\n" },
    { match: /northwind\.example/, body: "<title>Hi</title><p>Hello <b>world</b></p><script>x()</script>" },
    { match: /linkedin\.com\/robots\.txt/, body: "User-agent: *\nDisallow: /\n" },
    { match: /linkedin\.com\/company/, body: LI_EXACT },
  ], log);
  const driver = new RobotsGuardedDriver(new FetchDriver(fetcher), { fetcher, exempt: /(^|\.)linkedin\.com$/i });
  const result = await driver.get("https://northwind.example/");
  assert.equal(result.status, 200);
  assert.equal(result.text, "Hi Hello world");
  assert.match((log.find((item) => /northwind\.example\/$/.test(item.url))?.init?.headers as Record<string, string>)["User-Agent"], /OH-SHI/);
  await assert.rejects(() => driver.get("https://northwind.example/private/x"), RobotsDisallowed);
  assert.equal((await driver.get("https://www.linkedin.com/company/northwind")).status, 200);
  assert.ok(!log.some((item) => /linkedin\.com\/robots\.txt/.test(item.url)), "LinkedIn robots.txt is not consulted (documented owner choice)");
  await assert.rejects(() => createDriver({ FREE_CHECK_DRIVER: "camofox" }), /CAMOFOX_URL/);
  await assert.rejects(() => createDriver({ FREE_CHECK_DRIVER: "carrier-pigeon" }), /Unknown FREE_CHECK_DRIVER/);
  assert.equal((await createDriver({}, fetcher)).name, "fetch");
});

test("camofox client request shapes", async () => {
  const log: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = mockFetch([
    { match: /\/tabs\/tab-9\/snapshot$/, body: JSON.stringify({ snapshot: "heading Northwind Robotics\nlink View all 1,234 employees", url: "https://www.linkedin.com/company/northwind" }), type: "application/json" },
    { match: /\/tabs\/tab-9\/navigate$/, body: "{}", type: "application/json" },
    { match: /\/tabs\/tab-9$/, body: "{}", type: "application/json" },
    { match: /\/tabs$/, body: JSON.stringify({ tabId: "tab-9" }), type: "application/json" },
  ], log);
  assert.equal(camofoxConfigFromEnv({}), null);
  assert.equal(camofoxConfigFromEnv({ CAMOFOX_URL: "localhost:9377" }), null);
  const config = camofoxConfigFromEnv({ CAMOFOX_URL: "http://127.0.0.1:9377/", CAMOFOX_API_KEY: "k3y" })!;
  assert.equal(config.baseUrl, "http://127.0.0.1:9377");
  const driver = new CamofoxDriver(config, fetcher);
  const first = await driver.get("https://www.linkedin.com/company/northwind");
  assert.equal(first.status, 200);
  assert.match(first.text, /View all 1,234 employees/);
  await driver.get("https://northwind.example/");
  await driver.close();
  const [create, snap1, nav, snap2, del] = log;
  assert.equal(create.url, "http://127.0.0.1:9377/tabs");
  assert.equal(create.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(create.init?.body)), { userId: "oh-shi-free-check", sessionKey: "free-check", url: "https://www.linkedin.com/company/northwind" });
  assert.equal((create.init?.headers as Record<string, string>).Authorization, "Bearer k3y");
  assert.equal(snap1.url, `http://127.0.0.1:9377${CAMOFOX_ENDPOINTS.snapshot("tab-9")}`);
  assert.equal(snap1.init?.method, "GET");
  assert.equal(nav.url, "http://127.0.0.1:9377/tabs/tab-9/navigate");
  assert.deepEqual(JSON.parse(String(nav.init?.body)), { userId: "oh-shi-free-check", url: "https://northwind.example/" });
  assert.equal(snap2.url, "http://127.0.0.1:9377/tabs/tab-9/snapshot");
  assert.equal(del.init?.method, "DELETE");
  assert.equal(del.url, "http://127.0.0.1:9377/tabs/tab-9");
  const failing = new CamofoxDriver(config, mockFetch([{ match: /tabs/, status: 500, body: "boom" }]));
  await assert.rejects(() => failing.get("https://x.example/"), /HTTP 500/);
  // The snapshot can also be plain text.
  const plain = new CamofoxDriver(config, mockFetch([{ match: /snapshot/, body: "plain snapshot text" }, { match: /\/tabs$/, body: JSON.stringify({ id: 4 }), type: "application/json" }]));
  assert.equal((await plain.get("https://x.example/")).text, "plain snapshot text");
});

// ------------------------------------------------------------ policy + ledger
test("paid fallback runs only per item, only when available, only when the free route could not answer", () => {
  const base = { ageDays: 20, notFoundAfterDays: 14, paidAvailable: true, paidUsed: 0, paidMax: 10 };
  assert.equal(shouldFallbackToPaid({ ...base, free: "unanswered" }), true);
  assert.equal(shouldFallbackToPaid({ ...base, free: "not_found" }), true);
  assert.equal(shouldFallbackToPaid({ ...base, free: "not_found", ageDays: 5 }), false, "young raises are retried free first");
  assert.equal(shouldFallbackToPaid({ ...base, free: "confirmed" }), false);
  assert.equal(shouldFallbackToPaid({ ...base, free: "conflicting" }), false);
  assert.equal(shouldFallbackToPaid({ ...base, free: "unanswered", paidAvailable: false }), false, "switch off: never");
  assert.equal(shouldFallbackToPaid({ ...base, free: "unanswered", paidUsed: 10 }), false, "cap reached");
});

test("reliability: below the threshold recommends the paid route, but only with enough attempts", () => {
  const ledger = new Ledger();
  for (let index = 0; index < 12; index += 1) ledger.record("headcount:linkedin", index < 3 ? "answered" : index < 9 ? "blocked" : "error");
  for (let index = 0; index < 12; index += 1) ledger.record("raise:news", "answered");
  ledger.record("raise:sec", "blocked");
  const rows = assessReliability([{ method: "raise:news", attempts: 8, answered: 8, blocked: 0, errors: 0 }], ledger.list(), 0.5, 10);
  const by = Object.fromEntries(rows.map((row) => [row.method, row]));
  assert.equal(by["headcount:linkedin"].recommendPaid, true);
  assert.equal(by["headcount:linkedin"].rate, 0.25);
  assert.equal(by["raise:news"].attempts, 20);
  assert.equal(by["raise:news"].recommendPaid, false);
  assert.equal(by["raise:sec"].recommendPaid, false, "one attempt is not evidence");
});

test("config defaults and eligibility", () => {
  const config = freeCheckConfigFromEnv({});
  assert.equal(config.maxRaises, 60);
  assert.equal(config.minReliability, 0.5);
  assert.equal(config.windowDays, 45);
  assert.equal(freeCheckConfigFromEnv({ FREE_CHECK_MAX_RAISES: "5", FREE_MIN_RELIABILITY: "0.8", FREE_CHECK_LINKEDIN: "off" }).maxRaises, 5);
  assert.equal(freeCheckConfigFromEnv({ FREE_CHECK_LINKEDIN: "off" }).linkedinEnabled, false);
  assert.equal(freeCheckConfigFromEnv({}).linkedinEnabled, false);
  const list = [raise({ id: "a" }), raise({ id: "b", confirmStatus: "confirmed" }), raise({ id: "c", announcedOn: "2026-09-01" }), raise({ id: "d", country: "other" }), raise({ id: "e", announcedOn: "2026-12-11" })];
  assert.deepEqual(eligibleRaises(list, now, config).map((item) => item.id), ["e", "a"]);
  assert.equal(eligibleRaises(list, now, { ...config, maxRaises: 1 }).length, 1);
  const companies: CheckCompany[] = [
    { name: "A", domain: "a.example", linkedinUrl: "https://www.linkedin.com/company/a", openJobCount: 5 },
    { name: "B", domain: "b.example", linkedinUrl: "https://www.linkedin.com/company/b", openJobCount: 9 },
    { name: "C", domain: "c.example", linkedinUrl: null, openJobCount: 9 },
    { name: "D", domain: "d.example", linkedinUrl: "https://www.linkedin.com/company/d", openJobCount: 0 },
    { name: "E", domain: "e.example", linkedinUrl: "https://www.linkedin.com/company/e", openJobCount: 3 },
  ];
  const targets = headcountTargets(companies, new Set(["e.example"]), now, { ...config, maxHeadcount: 5 });
  assert.deepEqual(targets.map((item) => item.domain).sort(), ["a.example", "b.example"]);
});

// ------------------------------------------------------------- end to end run
test("run: confirms free, falls back per item when the switch is on, never when off", async () => {
  const config = { ...freeCheckConfigFromEnv({ FREE_CHECK_LINKEDIN: "on" }), linkedinDelayMs: 0 };
  const fetcher = mockFetch([
    { match: /efts\.sec\.gov.*Northwind/, body: efts([{ name: "Northwind Robotics, Inc.", filed: "2026-12-02" }]), type: "application/json" },
    { match: /efts\.sec\.gov/, body: efts([]), type: "application/json" },
    { match: /news\.google\.com/, body: rss(), type: "application/rss+xml" },
  ]);
  const driver = staticDriver({
    "https://www.linkedin.com/company/northwind": page(LI_EXACT),
    "https://www.linkedin.com/company/blocked": page(LI_AUTHWALL),
    "https://www.linkedin.com/company/ranged": page(LI_RANGE.replace("Northwind Robotics", "Ranged Co")),
  });
  const raises = [
    raise({ id: "ok" }),
    raise({ id: "old", companyName: "Obscure Labs", companyDomain: "obscure.example", announcedOn: "2026-11-20", amountUsd: 3_000_000, roundType: "seed" }),
    raise({ id: "young", companyName: "Fresh Inc", companyDomain: "fresh.example", announcedOn: "2026-12-11", amountUsd: 3_000_000, roundType: "seed" }),
  ];
  const companies: CheckCompany[] = [
    { name: "Northwind Robotics", domain: "northwind.example", linkedinUrl: "https://www.linkedin.com/company/northwind", openJobCount: 9 },
    { name: "Blocked Co", domain: "blocked.example", linkedinUrl: "https://www.linkedin.com/company/blocked", openJobCount: 5 },
    { name: "Ranged Co", domain: "ranged.example", linkedinUrl: "https://www.linkedin.com/company/ranged", openJobCount: 4 },
  ];
  const input = { raises, companies, headcountSnappedThisMonth: new Set<string>(), history: [], now, config };

  const paidCalls: string[] = [];
  const off = await runFreeCheck(input, { fetcher, driver, secUserAgent: "ua x@y.z", sleep: noSleep, paid: { raise: null, headcount: null } });
  assert.deepEqual(off.confirmations.map((item) => [item.id, item.confirmStatus, item.confirmedBy]).sort(), [["ok", "confirmed", "free:sec"], ["old", "not_found", "free:none"]]);
  assert.equal(off.counts.retry_later, 1, "a two-day-old raise with nothing found is retried, not marked not_found");
  assert.deepEqual(off.headcount.map((item) => [item.companyDomain, item.employeeCount, item.source]), [["northwind.example", 1234, "free:linkedin-public"]]);
  assert.ok(!off.headcount.some((item) => item.companyDomain === "ranged.example"), "a range is never stored as a count");
  assert.equal(off.headcountLines.find((line) => line.company === "ranged.example")?.result, "range");
  assert.equal(off.headcountLines.find((line) => line.company === "blocked.example")?.result, "blocked");
  assert.equal(paidCalls.length, 0);
  const rows = Object.fromEntries(off.ledger.map((row) => [row.method, row]));
  assert.equal(rows["headcount:linkedin"].attempts, 3);
  assert.equal(rows["headcount:linkedin"].blocked, 1);
  assert.equal(rows["headcount:linkedin"].answered, 2);

  const on = await runFreeCheck(input, {
    fetcher, driver, secUserAgent: "ua x@y.z", sleep: noSleep,
    paid: {
      raise: async (item) => { paidCalls.push(`raise:${item.id}`); return { status: "confirmed", note: "Aviato confirmed" }; },
      headcount: async (company) => { paidCalls.push(`headcount:${company.domain}`); return { employeeCount: 77 }; },
    },
  });
  assert.deepEqual(paidCalls.sort(), ["headcount:blocked.example", "headcount:ranged.example", "raise:old"], "only the items the free route could not answer");
  assert.equal(on.confirmations.find((item) => item.id === "old")?.confirmedBy, "aviato");
  assert.equal(on.confirmations.find((item) => item.id === "ok")?.confirmedBy, "free:sec", "free answers never reach the paid route");
  assert.equal(on.headcount.find((item) => item.companyDomain === "blocked.example")?.source, "linkedin");
  const report = renderFreeCheckReport(on, config, "static", "radar:free-check:t");
  assert.match(report, /Free check \(static driver\)/);
  assert.match(report, /headcount:linkedin/);
  assert.match(report, /https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1999888/);
});

test("run: when every method is blocked, nothing is stored and the paid route is recommended", async () => {
  const config = { ...freeCheckConfigFromEnv({ FREE_CHECK_LINKEDIN: "on" }), linkedinDelayMs: 0, minAttempts: 3 };
  const fetcher = mockFetch([{ match: /./, status: 429, body: "slow down" }]);
  const driver = staticDriver({});
  const companies: CheckCompany[] = ["a", "b", "c"].map((name) => ({ name, domain: `${name}.example`, linkedinUrl: `https://www.linkedin.com/company/${name}`, openJobCount: 2 }));
  const blockedDriver: PageDriver = { name: "blocked", get: async () => page(LI_AUTHWALL) };
  const result = await runFreeCheck({ raises: [raise({ id: "x" }), raise({ id: "y", companyName: "Other Co" }), raise({ id: "z", companyName: "Third Co" })], companies, headcountSnappedThisMonth: new Set(), history: [], now, config },
    { fetcher, driver, linkedinDriver: blockedDriver, secUserAgent: "ua x@y.z", sleep: noSleep, paid: { raise: null, headcount: null } });
  assert.equal(result.confirmations.length, 0);
  assert.equal(result.headcount.length, 0);
  const flagged = result.reliability.filter((row) => row.recommendPaid).map((row) => row.method);
  assert.ok(flagged.includes("raise:sec") && flagged.includes("raise:news") === true && flagged.includes("headcount:linkedin"), flagged.join());
  assert.match(renderFreeCheckReport(result, config, "x", "k"), /paid fallback recommended/);
  void driver;
});

// ------------------------------------------------------------ store + schema
test("free-check migration matches the lazy schema, and the store stamps confirmations once", async (t) => {
  const migration = await readFile("drizzle/0018_free_check.sql", "utf8");
  const squash = (value: string) => value.replace(/--.*$/gm, "").replace(/\s+/g, " ").replace(/;/g, "").trim();
  assert.equal(squash(migration), squash(FREE_CHECK_SCHEMA_STATEMENTS.join(" ")));
  assert.ok(IMPORT_KINDS.includes("confirmations") && IMPORT_KINDS.includes("free_check_ledger"));

  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "freecheck" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await persistRaises(db, [{ companyName: "Northwind Robotics", companyDomain: "northwind.example", roundType: "series_a", roundInferred: false, amountUsd: 18_000_000, announcedOn: "2026-12-09", sourceKind: "news", sourceUrl: "https://n/x", evidenceUrl: "https://n/x", investors: [], industry: null, region: null, country: "US", confidence: 70 }], "2026-12-10T00:00:00Z");
  const { id } = (await db.prepare("SELECT id FROM raises").first<{ id: string }>())!;
  const receipt = "https://www.sec.gov/Archives/edgar/data/1/2/primary_doc.xml";
  assert.equal(await persistConfirmations(db, [{ id, confirmStatus: "confirmed", confirmedBy: "free:sec", confirmedAt: "2026-12-12", evidenceUrl: receipt }]), 1);
  // A second, different verdict cannot overwrite the first.
  assert.equal(await persistConfirmations(db, [{ id, confirmStatus: "conflicting", confirmedBy: "free:news", confirmedAt: "2026-12-13", evidenceUrl: "https://example.com/y" }]), 0);
  const row = (await db.prepare("SELECT confirm_status, confirmed_by, confirmed_at, evidence_json, confidence, amount_usd FROM raises WHERE id=?").bind(id).first<Record<string, unknown>>())!;
  assert.deepEqual([row.confirm_status, row.confirmed_by, row.confirmed_at, row.confidence, row.amount_usd], ["confirmed", "free:sec", "2026-12-12", 70, 18_000_000]);
  assert.deepEqual(JSON.parse(String(row.evidence_json)), ["https://n/x", receipt]);

  await persistFreeCheckLedger(db, "radar:free-check:a", "2026-12-12", [{ method: "raise:sec", attempts: 4, answered: 3, blocked: 1, errors: 0 }]);
  await persistFreeCheckLedger(db, "radar:free-check:b", "2026-12-13", [{ method: "raise:sec", attempts: 6, answered: 6, blocked: 0, errors: 0 }]);
  await persistFreeCheckLedger(db, "radar:free-check:old", "2026-11-01", [{ method: "raise:sec", attempts: 50, answered: 0, blocked: 50, errors: 0 }]);
  const history = await freeCheckHistory(db, now);
  assert.deepEqual(history.map((item) => [item.method, item.attempts, item.answered]), [["raise:sec", 10, 9]]);

  await persistHeadcount(db, [{ companyDomain: "northwind.example", observedOn: "2026-12-13", employeeCount: 1234, source: "free:linkedin-public", sourceUrl: "https://www.linkedin.com/company/northwind" }]);
  const snap = await db.prepare("SELECT source, employee_count FROM headcount_snapshots").first<{ source: string; employee_count: number }>();
  assert.deepEqual(snap, { source: "free:linkedin-public", employee_count: 1234 });
});
