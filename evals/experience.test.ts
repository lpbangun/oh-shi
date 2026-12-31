import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { findJobs, type FindContext } from "../lib/find-jobs";
import { JOB_SEARCH_PARAMETERS, JobSearchError, buildJobSearchSql, parseJobSearch, type JobSearchInput } from "../lib/job-search";
import { validateParameters } from "../lib/intelligence-query";
import { cleanAddress } from "../lib/edge-cache";
import { radarTools, type McpHandlers } from "../lib/radar/mcp";
import { parseNaturalLanguageJobSearch } from "../lib/natural-language-job-search";
import { whyNotFull } from "../lib/why-not-full";
import { payWords, placeLine, postingsHref, readPostingsFilters, yearsNeeded } from "../lib/home/postings-shared";
import { yearsThatFit } from "../lib/my-years";

test("the years of the reader and unstated stay in the page address", () => {
  for (const years of ["0", "4", "10"]) {
    const href = `/postings?my_years=${years}&unstated=1`;
    assert.equal(postingsHref(readPostingsFilters(new URLSearchParams(href.split("?")[1]))), href);
  }
  for (const wrong of ["11", "-1", "2.5", "x"]) assert.equal(readPostingsFilters(new URLSearchParams({ my_years: wrong })).myYears, "");
});

test("a person fits jobs that ask for their years or up to 2 fewer", () => {
  assert.deepEqual([0, 1, 2, 3, 5, 10].map(yearsThatFit), [
    { from: 0, to: 1 }, { from: 0, to: 1 }, { from: 0, to: 2 }, { from: 1, to: 3 }, { from: 3, to: 5 }, { from: 8, to: null },
  ]);
});

const source = (path: string) => readFileSync(path, "utf8");
type Row = [id: string, title: string, pay: string, years: number | null, postedDaysAgo?: number, firstSeenDaysAgo?: number];
const ROWS: Row[] = [
  ["y0", "Software Engineer", "$150K–$200K", 0],
  ["y1", "Software Engineer", "$150K–$200K", 1],
  ["y2", "Software Engineer", "$150K–$200K", 2],
  ["y3", "Software Engineer", "$150K–$200K", 3],
  ["y5", "Software Engineer", "$150K–$200K", 5],
  ["y8", "Software Engineer", "$150K–$200K", 8],
  ["y12", "Software Engineer", "$150K–$200K", 12],
  ["ynone", "Software Engineer", "$150K–$200K", null],
  ["pay-good-no-years", "Payroll Analyst", "$150K–$200K", null],
  ["pay-bad-no-years", "Payroll Analyst", "$50K–$70K", null],
  ["pay-missing-good-years", "Payroll Analyst", "See posting", 3],
  ["pay-missing-no-years", "Payroll Analyst", "See posting", null],
  ["pay-good-bad-years", "Payroll Analyst", "$150K–$200K", 1],
  ["pm-none", "Product Manager", "$150K–$200K", null],
  ["da0", "Data Analyst", "$150K–$200K", 0],
];

async function site(t: { after(fn: () => unknown): void }, rows: Row[] = ROWS) {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "experience" } });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await database.batch([
    database.prepare("CREATE TABLE companies (id TEXT, name TEXT, slug TEXT, sector TEXT, industry TEXT, stage TEXT, hiring_score INT, latest_funding_date TEXT)"),
    database.prepare("INSERT INTO companies VALUES ('acme', 'Acme', 'acme', 'Other', '', 'Seed', 50, NULL)"),
    database.prepare(`CREATE TABLE jobs (id TEXT, title TEXT, company_id TEXT, location TEXT, remote_status TEXT, compensation TEXT, published_at TEXT,
      min_years INT, role_family TEXT, employment_type TEXT, status TEXT, first_seen_at TEXT, posting_kind TEXT AS ('role'))`),
    ...rows.map(([id, title, pay, years, posted = 2, firstSeen = 1]) =>
      database.prepare("INSERT INTO jobs VALUES (?, ?, 'acme', 'New York', 'On-site', ?, ?, ?, ?, 'Full-time', 'verified_open', ?)")
        .bind(id, title, pay, daysAgo(posted), years, /payroll/i.test(title) ? "GTM" : /product/i.test(title) ? "Product" : /data/i.test(title) ? "Data and research" : "Engineering", daysAgo(firstSeen))),
  ]);
  const plan = async (query: JobSearchInput, columns: string) => buildJobSearchSql(query, columns);
  const context: FindContext = {
    database, model: null, cache: {}, plan,
    count: async (query) => {
      const { countSql, bindings } = await plan(query, "jobs.id");
      return Number(await database.prepare(countSql).bind(...bindings).first<number>("total"));
    },
  };
  return (q: string, more: Record<string, string> = {}) => findJobs(context,
    parseJobSearch(new URLSearchParams({ q, posted_within_days: "0", ...more }), { defaultSort: "newest_match", defaultPostedDays: 14, allowOffset: true }),
    { sentence: q, addCloseMeaning: false, widerPeriodDays: 30 });
}

test("my_years fits stated years in its range and counts hidden jobs with no years", async (t) => {
  const find = await site(t);
  const ids = async (more: Record<string, string>) => (await find("software engineer", more)).jobs.map(({ id }) => id).sort();
  assert.deepEqual(await ids({ my_years: "0" }), ["y0", "y1"]);
  assert.deepEqual(await ids({ my_years: "1" }), ["y0", "y1"]);
  assert.deepEqual(await ids({ my_years: "3" }), ["y1", "y2", "y3"]);
  assert.deepEqual(await ids({ my_years: "10" }), ["y12", "y8"]);
  assert.deepEqual(await ids({ my_years: "3", include_unstated: "true" }), ["y1", "y2", "y3", "ynone"]);
  for (const my_years of ["0", "1", "3", "10"]) {
    const strict = await find("software engineer", { my_years });
    const all = await find("software engineer", { my_years, include_unstated: "true" });
    assert.equal(strict.unstated, 1, my_years);
    assert.equal(all.unstated, null, my_years);
    assert.equal(all.total - strict.total, strict.unstated, my_years);
  }
  const zero = await find("data analyst", { my_years: "10" });
  const zeroAll = await find("data analyst", { my_years: "10", include_unstated: "true" });
  assert.deepEqual([zero.total, zero.unstated, zeroAll.total], [0, 0, 0]);
  assert.equal(zeroAll.total - zero.total, zero.unstated);
  const none = await find("product manager", { my_years: "5" });
  assert.equal(none.total, 0);
  assert.equal(none.unstated, 1);
  assert.match(none.noMatch || "", /^No match/);
});

test("include_unstated works with pay, and a stated value outside a range never matches", async (t) => {
  const find = await site(t);
  const ids = async (more: Record<string, string>) => (await find("payroll analyst", more)).jobs.map(({ id }) => id).sort();
  const payPlain = await find("payroll analyst", { min_pay: "120" });
  const payAll = await find("payroll analyst", { min_pay: "120", include_unstated: "true" });
  assert.deepEqual(await ids({ min_pay: "120" }), ["pay-good-bad-years", "pay-good-no-years"]);
  assert.deepEqual(await ids({ min_pay: "120", include_unstated: "true" }),
    ["pay-good-bad-years", "pay-good-no-years", "pay-missing-good-years", "pay-missing-no-years"]);
  assert.equal(payPlain.withoutPay, 2);
  assert.equal(payAll.total - payPlain.total, payPlain.unstated);
  assert.equal(payPlain.unstated, 2);
  assert.equal(payAll.unstated, null);

  const strict = await find("payroll analyst", { my_years: "5", min_pay: "120" });
  const all = await find("payroll analyst", { my_years: "5", min_pay: "120", include_unstated: "true" });
  assert.equal(strict.total, 0);
  assert.equal(strict.unstated, 3);
  assert.equal(all.total - strict.total, strict.unstated);
  assert.equal(all.unstated, null);
  const both = await ids({ my_years: "5", min_pay: "120", include_unstated: "true" });
  assert.ok(both.includes("pay-good-no-years"), "good stated pay and no years matches");
  assert.ok(!both.includes("pay-bad-no-years"), "bad stated pay and no years never matches");
  assert.ok(!both.includes("pay-good-bad-years"), "stated years outside the range never match");
  assert.deepEqual(both, ["pay-good-no-years", "pay-missing-good-years", "pay-missing-no-years"]);
});

test("my_years parsing, explicit limits, and errors", () => {
  assert.equal(parseJobSearch(new URLSearchParams("my_years=0")).myYears, 0);
  assert.equal(parseJobSearch(new URLSearchParams("my_years=10")).myYears, 10);
  assert.equal(parseJobSearch(new URLSearchParams("my_years=3")).includeUnstated, false);
  assert.equal(parseJobSearch(new URLSearchParams("my_years=3&include_unstated=true")).includeUnstated, true);
  assert.throws(
    () => parseJobSearch(new URLSearchParams("my_years=11")),
    (error: unknown) => error instanceof JobSearchError && /my_years must be between 0 and 10/.test(error.message),
  );
  assert.throws(
    () => parseJobSearch(new URLSearchParams("my_years=3&max_years=5")),
    (error: unknown) => error instanceof JobSearchError && error.message === "Use my_years or max_years, not both.",
  );
  const fromSentence = parseJobSearch(new URLSearchParams("q=5+ years of experience&my_years=3"));
  assert.deepEqual([fromSentence.myYears, fromSentence.maxYears], [3, null]);
  const maxParam = parseJobSearch(new URLSearchParams("q=5+ years of experience&max_years=3"));
  assert.deepEqual([maxParam.myYears, maxParam.maxYears], [null, 3]);
  const dropNaturalZero = parseJobSearch(new URLSearchParams("q=no experience needed&max_years=3"));
  assert.deepEqual([dropNaturalZero.myYears, dropNaturalZero.maxYears], [null, 3]);
});

test("max_years alone keeps the old SQL and bindings, also with include_unstated", () => {
  const query = parseJobSearch(new URLSearchParams("max_years=3"));
  const plan = buildJobSearchSql(query, "jobs.id");
  assert.match(plan.countSql, /\(jobs\.min_years IS NULL OR jobs\.min_years <= \?\)/);
  assert.deepEqual(plan.bindings, ["verified_open", 3, "role"]);
  const withFlag = parseJobSearch(new URLSearchParams("max_years=3&include_unstated=true"));
  assert.deepEqual(buildJobSearchSql(withFlag, "jobs.id"), plan);
  assert.deepEqual([query.myYears, query.includeUnstated], [null, false]);
});

test("the read part and whyNotFull use my_years and state 0 clearly", async (t) => {
  const find = await site(t);
  const label = async (years: number) => (await find("software engineer", { my_years: String(years) })).read
    .find(({ name }) => name === "my_years")?.label;
  assert.equal(await label(0), "jobs that ask for 0 to 1 year");
  assert.equal(await label(1), "jobs that ask for 0 to 1 year");
  assert.equal(await label(2), "jobs that ask for 0 to 2 years");
  assert.equal(await label(4), "jobs that ask for 2 to 4 years");
  assert.equal(await label(10), "jobs that ask for 8 years or more");

  const base = { location: "New York", remoteStatus: "On-site", compensation: "$120K–$150K", company: { stage: "Seed" } };
  const query = parseJobSearch(new URLSearchParams("my_years=4"));
  assert.equal(whyNotFull({ ...base, minYearsExperience: 6 }, query), "asks for 6 years of experience");
  assert.equal(whyNotFull({ ...base, minYearsExperience: 1 }, query), "asks for only 1 year of experience");
  assert.equal(whyNotFull({ ...base, minYearsExperience: null }, query), "the posting states no years of experience");
  const open = { ...query, includeUnstated: true };
  assert.doesNotMatch(whyNotFull({ ...base, minYearsExperience: null }, open), /no years of experience/);
  const zero = parseJobSearch(new URLSearchParams("my_years=0"));
  assert.equal(whyNotFull({ ...base, minYearsExperience: 2 }, zero), "asks for 2 years of experience");
  assert.equal(whyNotFull({ ...base, minYearsExperience: 1 }, zero), "similar work with another title");
  const earlyOpen = parseJobSearch(new URLSearchParams("my_years=0&include_unstated=true"));
  assert.equal(whyNotFull({ ...base, title: "Senior Software Engineer", minYearsExperience: null }, earlyOpen), "a more senior title");
  assert.equal(whyNotFull({ ...base, title: "Senior Software Engineer", minYearsExperience: 0 }, earlyOpen), "similar work with another title");
  const laterOpen = parseJobSearch(new URLSearchParams("my_years=3&include_unstated=true"));
  assert.equal(whyNotFull({ ...base, title: "Senior Software Engineer", minYearsExperience: null }, laterOpen), "similar work with another title");
});

test("the sentences keep the old year rules and add only no experience needed", () => {
  const parsed = (sentence: string) => parseNaturalLanguageJobSearch(sentence, new Date("2026-12-23T22:00:00.000Z"));
  for (const sentence of [
    "no experience needed", "no experience required", "no experience necessary",
    "no sales experience required", "no prior experience necessary", "no experience is needed",
    "where no experience is required",
  ]) {
    const filters = parsed(sentence).filters;
    assert.equal(filters.my_years, 0, sentence);
    assert.equal(filters.entry_level, false, sentence);
    assert.equal(filters.q, null, sentence);
  }
  for (const sentence of ["I have no experience", "without experience", "first job", "entry level"]) {
    const filters = parsed(sentence).filters;
    assert.equal(filters.entry_level, true, sentence);
    assert.equal(filters.my_years, null, sentence);
  }
  const crypto = parsed("no crypto experience");
  assert.deepEqual([crypto.filters.my_years, crypto.filters.entry_level, crypto.filters.q, crypto.topic],
    [null, false, "no experience", "crypto"]);
  const old: Array<[string, Record<string, unknown>]> = [
    ["5+ years of experience", { max_years: 5 }],
    ["1 to 3 years of experience", { max_years: 3 }],
    ["at least 5 years of experience", { q: "least", max_years: 5 }],
    ["I have 4 years of experience", { max_years: 4 }],
    ["engineer with 5 to 7 years experience", { role_family: "Engineering", max_years: 7 }],
    ["5+ years in sales", { role_family: "GTM", max_years: 5 }],
  ];
  for (const [sentence, expected] of old) {
    const filters = parsed(sentence).filters;
    assert.equal(filters.my_years, null, sentence);
    const truthy = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
    assert.deepEqual(truthy, expected, sentence);
  }
});

test("with my_years 0, jobs that state 0 years come first in three orders, over pages, and comp_high stays", async (t) => {
  const rows: Row[] = [
    ["old-0", "Software Engineer", "$150K–$200K", 0, 10, 10],
    ["new-1", "Software Engineer", "$180K–$220K", 1, 1, 1],
  ];
  const find = await site(t, rows);
  for (const sort of ["newest_match", "posted", "signal"]) {
    const first = await find("software engineer", { sort, my_years: "0", limit: "1", offset: "0" });
    const second = await find("software engineer", { sort, my_years: "0", limit: "1", offset: "1" });
    assert.deepEqual(first.jobs.map(({ id }) => id), ["old-0"], sort);
    assert.deepEqual(second.jobs.map(({ id }) => id), ["new-1"], sort);
    assert.deepEqual([first.total, second.total], [2, 2], sort);
  }
  const byPay = await find("software engineer", { sort: "comp_high", my_years: "0" });
  assert.deepEqual(byPay.jobs.map(({ id }) => id), ["new-1", "old-0"]);
  const orderSql = (myYears: string, sort: string) => buildJobSearchSql(
    parseJobSearch(new URLSearchParams({ my_years: myYears, sort })), "jobs.id").dataSql;
  assert.match(orderSql("0", "newest_match"), /ORDER BY CASE WHEN jobs\.min_years = 0 THEN 0 ELSE 1 END,/);
  assert.match(orderSql("0", "signal"), /ORDER BY COALESCE\(jobs\.published_at < date\('now', '-1 year'\), 0\), CASE WHEN jobs\.min_years = 0 THEN 0 ELSE 1 END,/);
  assert.doesNotMatch(orderSql("1", "newest_match"), /CASE WHEN jobs\.min_years = 0/);
  assert.doesNotMatch(orderSql("0", "comp_high"), /CASE WHEN jobs\.min_years = 0/);
});

test("early my_years with include_unstated leaves out senior titles with no stated years, and counts them right", async (t) => {
  const rows: Row[] = [
    ["early-none", "Software Engineer", "$150K–$200K", null],
    ["early-senior", "Senior Software Engineer", "$150K–$200K", null],
    ["stated-senior-0", "Senior Software Engineer", "$150K–$200K", 0],
    ["stated-senior-1", "Senior Software Engineer", "$150K–$200K", 1],
    ["stated-senior-2", "Senior Software Engineer", "$150K–$200K", 2],
    ["stated-senior-3", "Senior Software Engineer", "$150K–$200K", 3],
  ];
  const find = await site(t, rows);
  const ids = async (more: Record<string, string>) => (await find("software engineer", more)).jobs.map(({ id }) => id).sort();
  for (const [my_years, expectedStrict, expectedAll, hidden] of [
    ["0", ["stated-senior-0", "stated-senior-1"], ["early-none", "stated-senior-0", "stated-senior-1"], 1],
    ["2", ["stated-senior-0", "stated-senior-1", "stated-senior-2"], ["early-none", "stated-senior-0", "stated-senior-1", "stated-senior-2"], 1],
    ["3", ["stated-senior-1", "stated-senior-2", "stated-senior-3"], ["early-none", "early-senior", "stated-senior-1", "stated-senior-2", "stated-senior-3"], 2],
  ] as const) {
    const strict = await find("software engineer", { my_years });
    const all = await find("software engineer", { my_years, include_unstated: "true" });
    assert.deepEqual(await ids({ my_years }), expectedStrict, my_years);
    assert.deepEqual(await ids({ my_years, include_unstated: "true" }), expectedAll, my_years);
    assert.equal(strict.unstated, hidden, my_years);
    assert.equal(all.total - strict.total, strict.unstated, my_years);
    assert.equal(all.unstated, null, my_years);
  }
});

test("the public lists and descriptions use my_years and leave the old names out", async () => {
  assert.ok(JOB_SEARCH_PARAMETERS.has("my_years"));
  assert.ok(JOB_SEARCH_PARAMETERS.has("include_unstated"));
  assert.ok(!JOB_SEARCH_PARAMETERS.has("min_years"));
  assert.doesNotThrow(() => validateParameters(new URLSearchParams("view=jobs&my_years=3&include_unstated=true"), "jobs"));
  assert.throws(() => validateParameters(new URLSearchParams("view=jobs&min_years=3"), "jobs"));
  for (const path of ["/postings", "/api/v1/dashboard/postings"]) {
    const clean = cleanAddress(new URL(`https://ohshi.work${path}?my_years=3&unstated=1`));
    assert.equal(clean.searchParams.get("my_years"), "3", path);
    assert.equal(clean.searchParams.get("unstated"), "1", path);
    assert.equal(clean.searchParams.has("experience"), false, path);
  }
  let sent = "";
  const tools = radarTools({ searchJobs: async (params: URLSearchParams) => { sent = params.toString(); return {}; } } as unknown as McpHandlers);
  const tool = tools.find(({ name }) => name === "search_jobs")!;
  const schema = tool.inputSchema.properties as Record<string, { minimum?: number; maximum?: number; description?: string }>;
  assert.equal(schema.my_years.minimum, 0);
  assert.equal(schema.my_years.maximum, 10);
  assert.match(schema.my_years.description || "", /0 to 10 \(10 = 10 or more\)/);
  assert.match(schema.my_years.description || "", /0 = jobs that ask for at most 1 year, those that ask for none first/);
  assert.match(tool.description, /include_unstated/);
  await tool.run({ my_years: 3, include_unstated: true });
  const params = new URLSearchParams(sent);
  assert.deepEqual([params.get("my_years"), params.get("include_unstated"), params.get("limit")], ["3", "true", "30"]);

  assert.doesNotMatch(source("app/llms.txt/route.ts"), /\bmin_years\b/);
  assert.doesNotMatch(source("lib/radar/mcp.ts"), /\bmin_years\b/);
  assert.doesNotMatch(source("app/api/v1/intelligence/route.ts"), /\bmin_years\b/);
  assert.doesNotMatch(source("docs/wiki/use-the-data.md"), /\bmin_years\b/);
  assert.doesNotMatch(source("docs/agent-map.md"), /\bmin_years\b/);
  assert.doesNotMatch(source("lib/home/postings.ts"), /"experience"|"min_years"/);
  assert.match(source("lib/home/postings.ts"), /params\.get\("my_years"\)/);
  assert.match(source("lib/home/postings.ts"), /years: job\.minYearsExperience \?\? null/);
  assert.match(source("lib/agent-pages.ts"), /read it yourself and send only the years of experience/);
});

test("the pay words, the years words and the place line follow the list rules", () => {
  assert.equal(payWords("", "", false), "Any");
  assert.equal(payWords("", "", true), "States pay");
  assert.equal(payWords("120", "", false), "$120K or more");
  assert.equal(payWords("", "160", false), "Up to $160K");
  assert.equal(payWords("120", "200", false), "$120K to $200K");
  assert.equal(payWords("120", "120", false), "$120K");
  assert.equal(payWords("125", "350", false), "$125K to $350K");
  assert.equal(payWords("120", "", true), "$120K or more");

  assert.equal(yearsNeeded(null), "");
  assert.equal(yearsNeeded(0), "0 years is enough");
  assert.equal(yearsNeeded(1), "1+ years");
  assert.equal(yearsNeeded(2), "2+ years");
  assert.equal(yearsNeeded(8), "8+ years");

  assert.equal(placeLine("New York, United States", "US"), "New York, United States");
  assert.equal(placeLine("Remote - US", "US"), "Remote - US");
  assert.equal(placeLine("Toronto, Ontario, Canada", "Canada"), "Toronto, Ontario, Canada");
  assert.equal(placeLine("San Francisco, CA", "US"), "San Francisco, CA, US");
  assert.equal(placeLine("Austin", "US"), "Austin, US");
  assert.equal(placeLine("", "US"), "US");
  assert.equal(placeLine("Remote", "US + Canada"), "Remote, US + Canada");
  assert.equal(placeLine("Remote - US or Canada", "US + Canada"), "Remote - US or Canada");
  assert.equal(placeLine("Campus, Boston", "US"), "Campus, Boston, US");
  assert.equal(placeLine("New York, USA", "US"), "New York, USA");
  assert.equal(placeLine("New York, U.S.", "US"), "New York, U.S.");
});
