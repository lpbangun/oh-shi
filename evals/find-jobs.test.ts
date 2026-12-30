import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Miniflare } from "miniflare";
import { findJobs, type FindContext } from "../lib/find-jobs";
import { locationCountries } from "../lib/job-normalization";
import { buildJobSearchSql, parseJobSearch, type JobSearchInput } from "../lib/job-search";
import { companyFit, type MeaningModel } from "../lib/meaning-search";
import { parseNaturalLanguageJobSearch } from "../lib/natural-language-job-search";
import { findPlaces, takePlaces } from "../lib/places";
import { titlesIn, widenFields } from "../lib/search-guide";
import guide from "../lib/search-guide.json";
import packed from "../lib/search-guide-vectors.json";
import { spreadCompanies } from "../lib/spread-companies";
import { DIMENSIONS, packVector, unpackVectors } from "../lib/vectors";
import { whyNotFull } from "../lib/why-not-full";

const NOW = new Date("2026-12-23T22:00:00.000Z");
const read = (sentence: string) => {
  const { filters, topic } = parseNaturalLanguageJobSearch(sentence, NOW);
  const set = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
  return topic ? { ...set, topic } : set;
};

test("one sentence gives the role, the place, the pay, the stage and the company field", () => {
  assert.deepEqual(read("GTM engineer New York City"), { q: "GTM engineer", location: "New York" });
  assert.deepEqual(read("GTM Associate at a marketing startup"), { q: "GTM Associate", topic: "marketing" });
  assert.deepEqual(read("Sales jobs in New York over $120K, posted this week"),
    { role_family: "GTM", location: "New York", min_pay: 120, posted_since: "2026-12-21T00:00:00.000Z" });
  assert.deepEqual(read("I want a chief of staff job at an early startup in San Francisco"), { q: "chief of staff", location: "San Francisco", stage: "early" });
  assert.deepEqual(read("find me something in healthcare operations"), { role_family: "Operations", topic: "healthcare" });
  assert.deepEqual(read("entry level sales job in NYC"), { role_family: "GTM", location: "New York", entry_level: true });
  assert.deepEqual(read("cold calling job, first job after college"), { q: "cold calling", entry_level: true });
  assert.deepEqual(read("founding engineer at a seed stage healthcare startup"), { q: "founding", role_family: "Engineering", stage: "Seed", topic: "healthcare" });
  assert.deepEqual(read("sales job at a company that makes AI for lawyers"), { role_family: "GTM", topic: "makes AI for lawyers" });
  assert.deepEqual(read("designer paying $50 an hour"), { q: "designer", min_pay: 104 });
  assert.deepEqual(read("data analyst with 2 years of experience in fintech"), { q: "data analyst", max_years: 2, topic: "fintech" });
  assert.deepEqual(read("jobs in marketing"), { role_family: "GTM" });
  assert.deepEqual(read("series A fintech sales"), { role_family: "GTM", stage: "Series A", topic: "fintech" });
  assert.deepEqual(read("healthcare operations"), { role_family: "Operations", topic: "healthcare" });
  assert.deepEqual(read("fintech jobs"), { q: "fintech", topic: "fintech" });
  assert.equal(read("security engineer").topic, undefined);
  assert.deepEqual(read("best jobs"), {});
  // Words that are no rule stay words.
  assert.equal(read("I like talking to clients all day").status, undefined);
  assert.equal(read("work with my hands").company, undefined);
  assert.equal(read("engineer at Boston Dynamics").company, "Boston Dynamics");
  assert.equal(read("engineer at boston dynamics").location, undefined);
  assert.equal(read("head of sales, New York or remote").location, "New York or Remote");
});

test("a pay range gives lowest and highest pay, and a ceiling gives only highest pay", () => {
  for (const [sentence, low, high] of [
    ["between $120K and $160K", 120, 160],
    ["$100k-$150k", 100, 150],
    ["$100K – $150K", 100, 150],
    ["from 120k to 160k", 120, 160],
    ["120k to 160k", 120, 160],
    ["$120,000 to $160,000", 120, 160],
    ["$120-160k", 120, 160],
  ] as const) {
    assert.deepEqual(read(sentence), { min_pay: low, max_pay: high }, sentence);
  }
  for (const sentence of ["$160K-$120K", "from 160k to 120k"]) {
    assert.deepEqual(read(sentence), { min_pay: 120, max_pay: 160 }, sentence);
  }
  assert.deepEqual(read("sales jobs between $120K and $160K"), { role_family: "GTM", min_pay: 120, max_pay: 160 });
  assert.match(parseNaturalLanguageJobSearch("between $120K and $160K", NOW).interpretation, /\$120K.*\$160K/);

  for (const [sentence, highest] of [
    ["under $90K", 90], ["up to $150k", 150], ["less than $120k", 120],
    ["below $150K", 150], ["at most $140k", 140], ["max $130k", 130],
  ] as const) {
    assert.deepEqual(read(sentence), { max_pay: highest }, sentence);
    const parsed = parseNaturalLanguageJobSearch(sentence, NOW);
    assert.equal(parsed.filters.min_pay, null);
    assert.match(parsed.interpretation, new RegExp(`up to \\$${highest}K`));
    assert.deepEqual(parsed.warnings, []);
  }

  assert.deepEqual(read("designer paying $50-$80 an hour"), { q: "designer", min_pay: 104, max_pay: 166 });
  assert.deepEqual(read("designer paying $50-80 an hour"), { q: "designer", min_pay: 104, max_pay: 166 });
  assert.deepEqual(read("engineer over $150K"), { role_family: "Engineering", min_pay: 150 });
  for (const sentence of ["engineer with 5 to 7 years experience", "2024 to 2026", "401k", "10k users"]) {
    const parsed = parseNaturalLanguageJobSearch(sentence, NOW);
    assert.equal(parsed.filters.min_pay, null, sentence);
    assert.equal(parsed.filters.max_pay, null, sentence);
  }
  assert.deepEqual(read("engineer with 5 to 7 years experience"), { role_family: "Engineering", max_years: 7 });
  assert.deepEqual(read("with 5 to 7 years experience"), { max_years: 7 });
});

test("a second pay figure does not replace the first, and a company name can start with a figure", () => {
  assert.equal(read("sales $120k base, $200k OTE").min_pay, 120);
  const bonus = read("sales over $150K, up to $20K bonus");
  assert.deepEqual([bonus.min_pay, bonus.max_pay], [150, undefined]);
  for (const company of ["1Password", "10x Genomics"]) {
    assert.deepEqual(read(`engineer at ${company}`), { company, role_family: "Engineering" });
  }
  assert.equal(read("data scientist from 2024 to 2026").company, undefined);
});

test("bootstrapped and self-funded companies are a stage, not a company field", () => {
  for (const sentence of ["bootstrapped startups", "bootstrapped companies", "at a bootstrapped startup", "self-funded startup", "self funded companies"]) {
    assert.deepEqual(read(sentence), { stage: "Bootstrapped" }, sentence);
  }
  assert.deepEqual(read("sales jobs at bootstrapped fintech startups"), { role_family: "GTM", stage: "Bootstrapped", topic: "fintech" });
  assert.deepEqual(read("bootstrap developer"), { q: "bootstrap developer" });
  assert.deepEqual(read("Bootstrap CSS"), { q: "Bootstrap CSS" });
});

test("a range joined by and needs between, and a percent is not pay", () => {
  assert.deepEqual(read("sales over $100K and 50% remote"), { q: "sales 50%", remote_status: "Remote", min_pay: 100 });
  for (const sentence of ["50% remote", "$50%", "engineer 50% salary"]) {
    const parsed = parseNaturalLanguageJobSearch(sentence, NOW);
    assert.equal(parsed.filters.min_pay, null, sentence);
    assert.equal(parsed.filters.max_pay, null, sentence);
  }
});

test("two pay limits in one sentence give the lowest and highest pay", () => {
  for (const sentence of ["engineer over $120k and under $160k", "engineer at least $120k and up to $160k"]) {
    assert.deepEqual(read(sentence), { role_family: "Engineering", min_pay: 120, max_pay: 160 }, sentence);
  }
  assert.deepEqual(read("under $160k but over $120k"), { min_pay: 120, max_pay: 160 });
});

test("no more than and not more than describe the highest pay only", () => {
  for (const sentence of ["no more than $150k", "not more than $150k"]) {
    assert.deepEqual(read(sentence), { max_pay: 150 }, sentence);
    const parsed = parseNaturalLanguageJobSearch(sentence, NOW);
    assert.equal(parsed.filters.min_pay, null);
    assert.equal(parsed.filters.q, null);
  }
});

test("an hourly range can repeat its unit on both sides", () => {
  assert.deepEqual(read("designer $50/hr to $80/hr"), { q: "designer", min_pay: 104, max_pay: 166 });
});

test("decimal pay works for hourly pay and thousands", () => {
  assert.deepEqual(read("$31.50–$38.50/hr"), { min_pay: 66, max_pay: 80 });
  assert.deepEqual(read("$31.50 an hour"), { min_pay: 66 });
  assert.deepEqual(read("$120.5k"), { min_pay: 121 });
});

test("401k and user counts are neither pay nor a company", () => {
  for (const sentence of [
    "software engineer with 401k",
    "software engineer with 401K",
    "software engineer with 401k and dental",
    "software engineer with 10k users",
    "software engineer with 10K USERS",
  ]) {
    const parsed = parseNaturalLanguageJobSearch(sentence, NOW);
    assert.equal(parsed.filters.company, null, sentence);
    assert.equal(parsed.filters.min_pay, null, sentence);
    assert.equal(parsed.filters.max_pay, null, sentence);
    assert.equal(parsed.filters.role_family, "Engineering", sentence);
    assert.doesNotMatch(parsed.filters.q || "", /401k|10k users/i, sentence);
  }
});

test("bootstrapped is a stage only when it describes the company", () => {
  assert.deepEqual(read("bootstrapped"), { stage: "Bootstrapped" });
  assert.deepEqual(read("bootstrapped saas"), { q: "saas", stage: "Bootstrapped" });
  assert.deepEqual(read("sales jobs, bootstrapped, remote"), { role_family: "GTM", remote_status: "Remote", stage: "Bootstrapped" });
  assert.deepEqual(read("companies that are bootstrapped"), { stage: "Bootstrapped" });
  for (const [sentence, q] of [
    ["self-funded health plans analyst", "self-funded health plans analyst"],
    ["Experience with self-funded insurance plans", "Experience self-funded insurance plans"],
    ["Sell to self-funded employers", "Sell to self-funded employers"],
    ["Loved by bootstrapped founders", "Loved by bootstrapped founders"],
  ] as const) {
    assert.deepEqual(read(sentence), { q }, sentence);
  }
});

test("a country, a first job, a recent raise and \"in an operations role\" are rules, not title words", () => {
  assert.deepEqual(read("product designer, remote US, over $150K"), { q: "product designer", country: "us", remote_status: "Remote", min_pay: 150 });
  assert.deepEqual(read("product designer, remote in the US"), { q: "product designer", country: "us", remote_status: "Remote" });
  assert.deepEqual(read("jobs in Canada for designers"), { q: "designers", country: "ca" });
  assert.equal(read("tell us about designer jobs").country, undefined);
  assert.deepEqual(read("I want to work on climate, in an operations role"), { role_family: "Operations", topic: "climate" });
  assert.deepEqual(read("I just graduated with a CS degree and want my first software job in Toronto"), { role_family: "Engineering", location: "Toronto", entry_level: true });
  assert.deepEqual(read("recent computer science graduate looking for work in Boston"), { q: "software engineer", location: "Boston", entry_level: true });
  assert.deepEqual(read("growth marketing, raised money recently"), { role_family: "GTM", raised_recently: true });
  assert.deepEqual(read("Which startups that raised money recently fit me?"), { raised_recently: true });
  assert.deepEqual(read("I have 3 years in customer success and want to move to product"), { role_family: "Product", max_years: 3 });
  assert.deepEqual(read("I'm a nurse looking to move into health tech, remote"), { q: "nurse", remote_status: "Remote", topic: "health tech" });
  assert.equal(parseJobSearch(new URLSearchParams("q=product designer, remote US")).country, "us");
  assert.equal(parseJobSearch(new URLSearchParams("min_pay=150000")).minPay, 150);
  assert.equal(parseJobSearch(new URLSearchParams("min_pay=150")).minPay, 150);
});

test("places are found with and without \"in\", and states hold their cities", () => {
  assert.deepEqual(takePlaces("designer in la"), { location: "Los Angeles", text: "designer" });
  assert.deepEqual(takePlaces("a la carte cook"), { location: null, text: "a la carte cook" });
  assert.deepEqual(takePlaces("nurse near Austin, TX or Dallas"), { location: "Austin or Dallas", text: "nurse near".slice(0, 5) });
  const fits = (place: string, location: string) => findPlaces(place)!.some(({ pattern }) => pattern.test(location));
  assert.ok(fits("California", "San Mateo, CA") && fits("California", "San Francisco") && !fits("California", "Toronto, CA"));
  assert.ok(fits("New York or San Francisco", "SF Office") && !fits("New York or San Francisco", "Boston"));
  assert.equal(findPlaces("New York or Atlantis"), null);
});

test("extra words, a past job, a kind of contract and \"building developer tools\" do not end up in the job title", () => {
  assert.deepEqual(read("Which startups that raised money recently fit me? I do growth marketing."), { role_family: "GTM", raised_recently: true });
  assert.deepEqual(read("I used to be a teacher and want to move into edtech"), { topic: "edtech" });
  assert.deepEqual(read("help me find a job building developer tools as a software engineer"), { role_family: "Engineering", topic: "developer tools" });
  assert.deepEqual(read("internships for software engineering this summer"), { role_family: "Engineering", employment_type: "Internship" });
  assert.deepEqual(read("part-time or contract writing work"), { q: "writing", employment_type: "Part time", or_employment_type: "Contract" });
  // A past job stays when nothing else is asked, and "was" in another sentence is not a past job.
  assert.match(String(read("former teacher, remote").q), /teacher/);
  assert.equal(widenFields("data analyst or analytics"), "data analyst or analytics");
  assert.match(widenFields("finance or accounting"), /controller/);
  assert.deepEqual(titlesIn("really good at growth marketing"), ["growth marketing"]);
  assert.deepEqual(titlesIn("make videos and posts for social media"), []);
});

test("a company with many clients is not in every field", () => {
  // Fifty companies: one works in the field, one has three postings for it among twenty others.
  const vector = (at: number) => Array.from({ length: DIMENSIONS }, (_, index) => (index === at ? 1 : 0));
  const jobs: Array<[company: number, at: number]> = [];
  for (let company = 0; company < 50; company += 1) for (let job = 0; job < 20; job += 1) {
    jobs.push([company, company === 0 || (company === 1 && job < 3) ? 0 : 1 + ((company + job) % 9)]);
  }
  const values = unpackVectors(jobs.map(([, at]) => packVector(vector(at))));
  const fit = companyFit(Float32Array.from(vector(0)), { ids: jobs.map((_, index) => String(index)), values, companies: Uint32Array.from(jobs, ([company]) => company), companyCount: 50 });
  assert.ok(fit.scores[0] >= fit.close);
  assert.ok(fit.scores[20] < fit.close);
});

type Row = [id: string, title: string, company: string, location: string, remote: string, pay: string, daysAgo: number, years: number | null];
const ROWS: Row[] = [
  ["gtm-ny-old", "GTM Engineer", "acme", "New York, NY", "On-site", "$140K–$180K", 25, 3],
  ["gtm-sf", "GTM Engineer", "beta", "San Francisco", "On-site", "$150K–$190K", 2, 3],
  ["ae-ny", "Account Executive", "acme", "New York", "On-site", "$90K–$130K", 3, 3],
  ["ae-ny-low", "Account Executive", "beta", "New York", "Hybrid", "$60K–$80K", 3, 1],
  ["ae-ny-no-pay", "Sales Manager", "beta", "New York", "Hybrid", "See posting", 3, 6],
  ["salesforce", "Salesforce Administrator", "beta", "New York", "Hybrid", "$130K–$150K", 3, 2],
  ["nurse-remote", "Registered Nurse", "beta", "Remote, United States", "Remote", "See posting", 5, null],
  ["cos", "Chief of Staff", "beta", "San Francisco", "On-site", "See posting", 5, null],
  ["support", "Customer Support Specialist", "acme", "Boston", "On-site", "See posting", 5, 1],
];

async function site(t: { after(fn: () => unknown): void }, model: MeaningModel | null = null, addRows?: (database: D1Database, posted: string) => D1PreparedStatement[], planned: JobSearchInput[] = []) {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "find" } });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await database.batch([
    database.prepare("CREATE TABLE ai_free_usage (day TEXT PRIMARY KEY, neurons REAL)"),
    database.prepare("CREATE TABLE job_vectors (job_id TEXT PRIMARY KEY, source_key TEXT, vector TEXT)"),
    database.prepare("CREATE TABLE companies (id TEXT, name TEXT, slug TEXT, sector TEXT, industry TEXT, stage TEXT, hiring_score INT, latest_funding_date TEXT)"),
    database.prepare("INSERT INTO companies VALUES ('acme','Acme','acme','Other','','Series A',50,date('now','-20 day')), ('beta','Beta','beta','Other','','Not published',50,NULL)"),
    database.prepare(`CREATE TABLE jobs (id TEXT, title TEXT, company_id TEXT, location TEXT, remote_status TEXT, compensation TEXT, published_at TEXT,
      min_years INT, role_family TEXT, employment_type TEXT, status TEXT, first_seen_at TEXT, posting_kind TEXT AS ('role'))`),
    ...ROWS.map(([id, title, company, location, remote, pay, days, years]) => database.prepare("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?,'Full-time','verified_open',?)")
      .bind(id, title, company, location, remote, pay, daysAgo(days), years, /sales|account|gtm/i.test(title) ? "GTM" : "Other", daysAgo(1))),
    ...ROWS.map(([id]) => database.prepare("INSERT INTO job_vectors VALUES (?, '1', ?)").bind(id, packed.topics[0])),
  ]);
  if (addRows) await database.batch(addRows(database, daysAgo(2)));
  const plan = async (query: JobSearchInput, columns: string) => {
    planned.push(query);
    const places = findPlaces(query.location);
    const known = [...ROWS.map((row) => row[3]), "Chicago", "Toronto", "Montreal"];
    const inCountry = known.filter((location) => locationCountries(location).has(query.country as "us" | "ca"));
    return buildJobSearchSql(query, columns, inCountry, query.excludeCompanies, places && known.filter((location) => places.some(({ pattern }) => pattern.test(location))));
  };
  const context: FindContext = { database, model, cache: {}, plan, count: async (query) => {
    const { countSql, bindings } = await plan(query, "jobs.id");
    return Number(await database.prepare(countSql).bind(...bindings).first<number>("total"));
  } };
  return (q: string, more: Record<string, string> = {}) => findJobs(context,
    parseJobSearch(new URLSearchParams({ q, ...more }), { defaultSort: "newest_match", defaultPostedDays: 14, allowOffset: true }), { sentence: q, addCloseMeaning: false, widerPeriodDays: 30 });
}

test("no match in 14 days: look back 30 days, then say so and give the closest jobs", async (t) => {
  const find = await site(t);
  const ids = (found: Awaited<ReturnType<typeof find>>) => found.jobs.map(({ id }) => id);

  const older = await find("GTM engineer New York City");
  assert.deepEqual([ids(older), older.total, older.widenedToDays, older.noMatch], [["gtm-ny-old"], 1, 30, null]);

  const none = await find("nurse in Montreal");
  assert.equal(none.total, 0);
  assert.match(none.noMatch!, /^No match in Montreal in the last 30 days for: nurse\. These jobs are the closest\.$/);
  assert.deepEqual(ids(none), ["nurse-remote"]);

  // A place that is not on our list is still a place.
  assert.match((await find("nurse in Tulsa")).noMatch!, /^No match in Tulsa/);
  assert.match((await find("Notion")).noMatch || "", /^No match/);

  // Titles that only resemble the one asked are not sold as that title.
  const loose = await find("specialist customer in Boston");
  assert.deepEqual([ids(loose), loose.total, loose.sameTitle], [["support"], 1, []]);
  const elsewhere = await find("sales manager or administrator salesforce in New York", { posted_within_days: "" });
  assert.equal(elsewhere.sameTitle, null, "one of the titles is there");

  const early = await find("chief of staff at an early startup in San Francisco");
  assert.match(early.noMatch!, /Seed or Series A/);
  assert.deepEqual(ids(early), ["cos"]);
});

test("a search that drops one rule after the other compares the words with all open jobs only once", async (t) => {
  const planned: JobSearchInput[] = [];
  const find = await site(t, null, undefined, planned);
  assert.deepEqual((await find("nurse in Montreal")).jobs.map(({ id }) => id), ["nurse-remote"]);
  const allDates = planned.filter(({ postedSince, status }) => !postedSince && status === "verified_open");
  assert.ok(allDates.some(({ jobIds }) => jobIds?.length === 1), "the next questions use the ids");
  for (const wordsIn of ["all", "title"]) assert.ok(allDates.filter(({ q, wordsIn: place }) => q && (place || "all") === wordsIn).length <= 1, wordsIn);
});

test("\"sales\" is not Salesforce, and a pay limit says how many jobs it hides", async (t) => {
  const find = await site(t);
  const paid = await find("sales jobs in New York over $120K");
  assert.deepEqual(paid.jobs.map(({ id }) => id), ["ae-ny"]);
  assert.equal(paid.withoutPay, 1);
  assert.deepEqual(paid.read.map(({ name, label }) => `${name}: ${label}`), ["role: sales jobs", "location: in New York", "min_pay: $120K or more a year"]);
  assert.deepEqual((await find("entry level sales jobs in New York")).jobs.map(({ id }) => id), ["ae-ny-low"]);
  // A company without a known stage is shown too, after the sure ones and marked.
  const early = await find("sales jobs", { stage: "early" });
  assert.deepEqual([early.total, early.withoutStage, early.jobs[0].id, early.jobs[0].unknownStage], [1, 2, "ae-ny", undefined]);
  assert.deepEqual(early.jobs.slice(1).map((job) => [job.id, job.unknownStage]).sort(), [["ae-ny-low", true], ["ae-ny-no-pay", true]]);
});

test("a sentence that no title holds becomes job titles, and the free allowance is not needed for plain titles", async (t) => {
  const roles = unpackVectors(packed.roles);
  const support = guide.roles.findIndex(({ titles }) => titles.includes("customer support"));
  let calls = 0;
  const find = await site(t, { async run(_model, { text }) {
    calls += 1;
    return { data: text.map(() => Array.from(roles.subarray(support * DIMENSIONS, (support + 1) * DIMENSIONS), (value) => value / 127)) };
  } });
  assert.equal((await find("account executive")).total, 2);
  assert.equal(calls, 0);
  const found = await find("I like talking to clients all day and fixing their issues");
  assert.equal(found.jobs[0].id, "support");
  assert.match(found.read[0].label, /^customer support, support specialist/);
  await find("I like talking to clients all day and fixing their issues");
  assert.equal(calls, 1, "the same sentence is read once");
});

test("no company that is clearly in the field is no match, and a sure company comes before a sure stage", async (t) => {
  const field = Array.from(unpackVectors(packed.topicCompanies).subarray(0, DIMENSIONS), (value) => value / 127);
  // 40 companies: number 0 works in the field but has no known stage; the others are Series A in unrelated fields.
  const far = (company: number) => packVector(field.map((_, index) => Math.sin((index + 1) * (company + 1) * 1.7)));
  const find = await site(t, { run: async (_model, { text }) => ({ data: text.map(() => field) }) }, (database, posted) =>
    Array.from({ length: 40 }, (_, company) => [
      database.prepare("INSERT INTO companies VALUES (?, ?, ?, 'Other', '', ?, 50, NULL)").bind(`c${company}`, `Company ${company}`, `c${company}`, company ? "Series A" : "Not published"),
      database.prepare("INSERT INTO jobs VALUES (?, 'Account Executive', ?, 'Boston', 'On-site', 'See posting', ?, NULL, 'GTM', 'Full-time', 'verified_open', ?)").bind(`job${company}`, `c${company}`, posted, posted),
      database.prepare("INSERT INTO job_vectors VALUES (?, '1', ?)").bind(`job${company}`, company ? far(company) : packVector(field)),
    ]).flat());
  // The two companies of the shared rows would also count as close.
  const found = await find("series A fintech sales", { exclude_companies: "acme,beta" });
  assert.equal(found.total, 0);
  assert.match(found.noMatch!, /^No match in the last 30 days for: sales jobs, companies close to “fintech”, Series A\. These jobs are the closest\.$/);
  assert.deepEqual([found.jobs[0].id, found.jobs[0].unsureField], ["job0", undefined]);
  assert.ok(found.jobs.length > 1 && found.jobs.slice(1).every((job) => job.unsureField));
  assert.equal((await find("fintech sales", { exclude_companies: "acme,beta" })).noMatch, null);
});

test("a close job says which rules it breaks", () => {
  const query = parseJobSearch(new URLSearchParams({ location: "New York", stage: "early", min_pay: "120", max_years: "3", posted_within_days: "14" }));
  const now = Date.now();
  const job = { location: "Boston", remoteStatus: "On-site", compensation: "$80K–$90K", publishedAt: new Date(now - 40 * 86_400_000).toISOString(), minYearsExperience: 7,
    company: { stage: "Series C" } };
  assert.equal(whyNotFull(job, query, { now }), "in Boston, not in New York; posted 40 days ago; the company is at Series C; the pay is $80K–$90K; asks for 7 years of experience");
});

test("jobs that are only older come first and are named; a first job is never a senior title before other places are tried", async (t) => {
  const add = (rows: Array<[string, string, string, number | null, number]>) => (database: D1Database) => rows.map(([id, title, location, years, days]) =>
    database.prepare("INSERT INTO jobs VALUES (?, ?, 'beta', ?, 'On-site', '$100K–$150K', ?, ?, 'Engineering', 'Full-time', 'verified_open', ?)")
      .bind(id, title, location, new Date(Date.now() - days * 86_400_000).toISOString(), years, new Date().toISOString()));
  const find = await site(t, null, add([
    ["cos-old", "Chief of Staff", "Chicago", null, 60], ["staff-toronto", "Staff Software Engineer", "Toronto", 8, 2], ["junior-montreal", "Software Engineer", "Montreal", 1, 3],
  ]));
  const old = await find("chief of staff in Chicago");
  assert.deepEqual([old.total, old.older, old.jobs[0].id], [0, 1, "cos-old"]);
  assert.match(old.noMatch!, /^No match in Chicago in the last 30 days for: chief of staff\. But 1 open job fits everything else\./);

  const first = await find("first software job in Toronto");
  assert.match(first.noMatch!, /^No match in Toronto/);
  assert.deepEqual(first.jobs.slice(0, 2).map(({ id }) => id), ["junior-montreal", "staff-toronto"]);

  // Acme raised 20 days ago; we know of no raise by Beta.
  const raised = await find("which startups that raised money recently fit me?");
  assert.deepEqual(raised.jobs.map(({ id }) => id).sort(), ["ae-ny", "support"]);
  assert.match(raised.warnings.join(" "), /No kind of work was named/);
});

test("two kinds of contract are one rule, also from the title, and a job with another contract says so", async (t) => {
  const find = await site(t, null, (database, posted) => [
    database.prepare("INSERT INTO jobs VALUES ('writer-contract','Technical Writer (Contract)','acme','Remote','Remote','See posting',?,2,'Other','See posting','verified_open',?)").bind(posted, posted),
    database.prepare("INSERT INTO jobs VALUES ('editor-part','Editor','acme','Remote','Remote','See posting',?,2,'Other','PartTime','verified_open',?)").bind(posted, posted),
    database.prepare("INSERT INTO jobs VALUES ('writer-full','Copywriter','acme','Remote','Remote','See posting',?,2,'Other','FullTime','verified_open',?)").bind(posted, posted),
  ]);
  const found = await find("part-time or contract writing work");
  assert.deepEqual(found.jobs.map(({ id }) => id).sort(), ["editor-part", "writer-contract"]);
  const query = parseJobSearch(new URLSearchParams({ q: "part-time or contract writing work" }));
  const job = { location: "Remote", remoteStatus: "Remote", title: "Copywriter" };
  assert.equal(whyNotFull({ ...job, employmentType: "FullTime" }, query), "not marked as Part time or Contract");
  assert.equal(whyNotFull({ ...job, employmentType: "PartTime" }, query, { similarWork: true }), "similar work with another title");
});

test("one very large company does not fill the first page, and keeps every place when it is named", async (t) => {
  const others = Array.from({ length: 25 }, (_, index) => `small${index}`);
  const find = await site(t, null, (database) => {
    const day = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const add = (id: string, title: string, company: string, days: number) => database.prepare("INSERT INTO jobs VALUES (?,?,?,'Remote','Remote','See posting',?,2,'Engineering','Full-time','verified_open',?)")
      .bind(id, title, company, day(days), day(1));
    return [
      ...["giant", ...others].map((id) => database.prepare("INSERT INTO companies VALUES (?,?,?,'Other','','Not published',50,NULL)").bind(id, id === "giant" ? "Giantco" : id, id)),
      // The large company has the newest postings, so every one of them would come first.
      ...Array.from({ length: 200 }, (_, index) => add(`giant-${index}`, "Software Engineer", "giant", 1)),
      ...others.map((id) => add(id, "Software Engineer", id, 5)),
      ...Array.from({ length: 5 }, (_, index) => add(`giant-chief-${index}`, "Chief of Staff", "giant", 40)),
    ];
  });
  const count = (ids: string[]) => ids.filter((id) => id.startsWith("giant")).length;
  const page = async (q: string, offset = 0, limit = 20) => (await find(q, { limit: String(limit), offset: String(offset) })).jobs.map(({ id }) => id);
  for (const q of ["software engineer", "engineering jobs"]) {
    const first = await page(q);
    assert.equal(first.length, 20);
    assert.equal(count(first), 3);
    assert.ok(count(await page(q, 0, 10)) <= 3);
    // The rest comes after, and pages never repeat a job.
    const all = [...first, ...await page(q, 20), ...await page(q, 40)];
    assert.equal(new Set(all).size, 60);
    assert.equal((await find(q)).total, 225);
  }
  assert.equal(count(await page("software engineer at Giantco")), 20);
  assert.equal((await find("software engineer", { sort: "posted" })).jobs[0].id.startsWith("giant"), true);
  // An exact title is not pushed away by other titles.
  assert.equal(count((await find("chief of staff", { posted_within_days: "90" })).jobs.map(({ id }) => id)), 5);
});

test("the limit for one company never mixes a better group with a weaker one", () => {
  const job = (company: string, count: number) => Array.from({ length: count }, (_, index) => `${company}${index}`);
  const company = (id: string) => id[0];
  assert.deepEqual(spreadCompanies([[...job("a", 5), "b0"], ["c0"]], company, 20), ["a0", "a1", "a2", "b0", "a3", "a4", "c0"]);
  assert.deepEqual(spreadCompanies([[...job("a", 5), "b0"]], company, 20, 20), ["a0", "a1", "a2", "a3", "a4", "b0"]);
});

test("a short list is filled with older jobs that have the title", async (t) => {
  const found = await (await site(t))("GTM engineer");
  assert.deepEqual(found.jobs.map(({ id, olderJob }) => [id, Boolean(olderJob)]), [["gtm-sf", false], ["gtm-ny-old", true]]);
});

test("the best jobs without a kind of work are a mix of companies, not only the newest", async (t) => {
  const find = await site(t);
  const { jobs, total } = await find("Find me the best startup jobs");
  assert.equal(total, 8);
  assert.equal(jobs[0].id, "ae-ny", "recent raise and stated pay");
  assert.equal(new Set(jobs.map(({ id }) => id)).size, 8);
  assert.ok(ROWS.find(([id]) => id === jobs[1].id)![2] === "beta", "then another company");
});

test("the numbers of the search guide belong to its text", () => {
  // Fails after a change of search-guide.json without scripts/search-guide/build.py.
  assert.equal(packed.guide, createHash("sha256").update(readFileSync("lib/search-guide.json")).digest("hex"));
  assert.deepEqual([packed.roles.length, packed.topics.length], [guide.roles.length, guide.topics.length]);
});
