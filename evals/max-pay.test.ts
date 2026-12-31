// Tests of the highest pay (max_pay) and of stage=Bootstrapped.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Miniflare } from "miniflare";
import { findJobs, type FindContext } from "../lib/find-jobs";
import { JOB_SEARCH_PARAMETERS, JobSearchError, buildJobSearchSql, parseJobSearch, type JobSearchInput } from "../lib/job-search";
import { validateParameters } from "../lib/intelligence-query";
import { cleanAddress } from "../lib/edge-cache";
import { radarTools, type McpHandlers } from "../lib/radar/mcp";
import { whyNotFull } from "../lib/why-not-full";

const source = (path: string) => readFileSync(path, "utf8");

type Row = [id: string, title: string, company: string, pay: string];

const COMPANIES: Array<[id: string, name: string, stage: string]> = [
  ["acme", "Acme", "Seed"],
  ["bootco", "BootCo", "Bootstrapped"],
  ["blankco", "BlankCo", "Not published"],
];

const ROWS: Row[] = [
  ["j-range", "Software Engineer", "acme", "$150K–$200K"],
  ["j-hourly", "Software Engineer", "acme", "$40–$50/hr"],
  ["j-single", "Software Engineer", "acme", "$160K"],
  ["j-cad", "Software Engineer", "acme", "CA$120K–CA$150K"],
  ["j-none", "Software Engineer", "acme", "See posting"],
  ["j-boot", "Account Executive", "bootco", "$100K–$150K"],
  ["j-seed", "Account Executive", "acme", "$100K–$150K"],
  ["j-unknown", "Account Executive", "blankco", "$100K–$150K"],
];

async function site(t: { after(fn: () => unknown): void }, planned?: JobSearchInput[]) {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "max-pay" } });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await database.batch([
    database.prepare("CREATE TABLE companies (id TEXT, name TEXT, slug TEXT, sector TEXT, industry TEXT, stage TEXT, hiring_score INT, latest_funding_date TEXT)"),
    ...COMPANIES.map(([id, name, stage]) =>
      database.prepare("INSERT INTO companies VALUES (?, ?, ?, 'Other', '', ?, 50, NULL)").bind(id, name, id, stage)),
    database.prepare(`CREATE TABLE jobs (id TEXT, title TEXT, company_id TEXT, location TEXT, remote_status TEXT, compensation TEXT, published_at TEXT,
      min_years INT, role_family TEXT, employment_type TEXT, status TEXT, first_seen_at TEXT, posting_kind TEXT AS ('role'))`),
    ...ROWS.map(([id, title, company, pay]) =>
      database.prepare("INSERT INTO jobs VALUES (?, ?, ?, 'New York', 'On-site', ?, ?, 2, ?, 'Full-time', 'verified_open', ?)")
        .bind(id, title, company, pay, daysAgo(2), /account/i.test(title) ? "GTM" : "Engineering", daysAgo(1))),
  ]);
  const plan = async (query: JobSearchInput, columns: string) => {
    planned?.push(query);
    return buildJobSearchSql(query, columns);
  };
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

test("max_pay is read in thousands and dollars, min_pay above max_pay is refused, and a parameter wins over the sentence", () => {
  assert.equal(parseJobSearch(new URLSearchParams("max_pay=160000")).maxPay, 160);
  assert.equal(parseJobSearch(new URLSearchParams("max_pay=160")).maxPay, 160);
  assert.ok(JOB_SEARCH_PARAMETERS.has("max_pay"));
  assert.throws(
    () => parseJobSearch(new URLSearchParams("min_pay=200&max_pay=100")),
    (error: unknown) => error instanceof JobSearchError && /min_pay.*max_pay/.test(error.message),
  );
  const fromSentence = parseJobSearch(new URLSearchParams("q=software engineer over $100K&max_pay=80"));
  assert.deepEqual([fromSentence.minPay, fromSentence.maxPay], [null, 80]);
  assert.deepEqual(
    [parseJobSearch(new URLSearchParams("min_pay=150")).maxPay, parseJobSearch(new URLSearchParams("max_pay=150")).minPay],
    [null, null],
  );
});

test("a pay range matches at both edges of the wanted range, including hourly, single, CAD and no pay", async (t) => {
  const find = await site(t);
  const found = async (more: Record<string, string>) => {
    const result = await find("software engineer", more);
    return { total: result.total, ids: result.jobs.map(({ id }) => id) };
  };

  const maxEdge = await found({ max_pay: "150" });
  assert.equal(maxEdge.total, 3);
  assert.ok(maxEdge.ids.includes("j-range"));
  const minEdge = await found({ min_pay: "200" });
  assert.deepEqual([minEdge.total, minEdge.ids], [1, ["j-range"]]);
  assert.ok(!(await found({ max_pay: "149" })).ids.includes("j-range"));
  assert.equal((await found({ min_pay: "201" })).total, 0);

  const singleMax = await found({ max_pay: "160" });
  assert.equal(singleMax.total, 4);
  assert.ok(singleMax.ids.includes("j-single"));
  assert.ok(!(await found({ max_pay: "159" })).ids.includes("j-single"));
  assert.ok((await found({ min_pay: "160" })).ids.includes("j-single"));
  assert.ok(!(await found({ min_pay: "161" })).ids.includes("j-single"));

  const hourlyMax = await found({ max_pay: "84" });
  assert.ok(hourlyMax.ids.includes("j-hourly"));
  assert.equal((await found({ max_pay: "83" })).total, 0);
  assert.ok((await found({ min_pay: "104" })).ids.includes("j-hourly"));
  assert.ok(!(await found({ min_pay: "105" })).ids.includes("j-hourly"));

  const cadMax = await found({ max_pay: "87" });
  assert.ok(cadMax.ids.includes("j-cad"));
  assert.ok(!(await found({ max_pay: "86" })).ids.includes("j-cad"));
  assert.ok((await found({ min_pay: "108" })).ids.includes("j-cad"));
  assert.ok(!(await found({ min_pay: "109" })).ids.includes("j-cad"));

  const allPaid = await found({ max_pay: "999" });
  assert.equal(allPaid.total, 4);
  assert.ok(!allPaid.ids.includes("j-none"));
});

test("the read parts name the pay label once: both limits, lowest only, highest only", async (t) => {
  const find = await site(t);
  const part = async (more: Record<string, string>) => (await find("software engineer", more)).read
    .find(({ name }) => name === "min_pay" || name === "max_pay");
  assert.deepEqual(await part({ min_pay: "120", max_pay: "160" }), { name: "min_pay", label: "$120K to $160K a year" });
  assert.deepEqual(await part({ min_pay: "120" }), { name: "min_pay", label: "$120K or more a year" });
  assert.deepEqual(await part({ max_pay: "160" }), { name: "max_pay", label: "up to $160K a year" });
});

test("withoutPay counts hidden jobs with only max_pay, and relaxed searches drop both pay limits", async (t) => {
  const planned: JobSearchInput[] = [];
  const find = await site(t, planned);
  const maxOnly = await find("software engineer", { max_pay: "160" });
  assert.equal(maxOnly.withoutPay, 1);

  planned.length = 0;
  const relaxed = await find("software engineer", { min_pay: "120", max_pay: "140" });
  assert.equal(relaxed.total, 0);
  assert.ok(relaxed.jobs.some(({ id }) => id === "j-range"));
  assert.ok(planned.some(({ minPay, maxPay }) => minPay === null && maxPay === null));
  assert.ok(planned.every(({ minPay, maxPay }) => (minPay == null) === (maxPay == null)), "no relaxed search keeps just one pay limit");
});

test("whyNotFull gives one pay reason, including no pay, hourly and Canadian dollars", () => {
  const max = parseJobSearch(new URLSearchParams("max_pay=160"));
  const both = { ...parseJobSearch(new URLSearchParams("min_pay=220")), maxPay: 160 };
  const base = { location: "New York", remoteStatus: "On-site", company: { stage: "Seed" } };
  const payReasons = (compensation: string, query: JobSearchInput) => whyNotFull({ ...base, compensation }, query)
    .split("; ").filter((reason) => reason === "the posting states no pay" || reason.startsWith("the pay is "));
  assert.deepEqual(payReasons("$120K–$150K", max), []);
  assert.deepEqual(payReasons("$170K–$200K", max), ["the pay is $170K–$200K"]);
  assert.deepEqual(payReasons("See posting", max), ["the posting states no pay"]);
  assert.deepEqual(payReasons("", max), ["the posting states no pay"]);
  assert.deepEqual(payReasons("$170K–$200K", both), ["the pay is $170K–$200K"]);
  assert.deepEqual(payReasons("$40–$50/hr", parseJobSearch(new URLSearchParams("max_pay=83"))), ["the pay is $40–$50/hr"]);
  assert.deepEqual(payReasons("$40–$50/hr", parseJobSearch(new URLSearchParams("max_pay=84"))), []);
  assert.deepEqual(payReasons("CA$120K–CA$150K", parseJobSearch(new URLSearchParams("max_pay=86"))), ["the pay is CA$120K–CA$150K"]);
  assert.deepEqual(payReasons("CA$120K–CA$150K", parseJobSearch(new URLSearchParams("max_pay=87"))), []);
});

test("stage=Bootstrapped neither adds nor counts unknown stages, while Seed still does", async (t) => {
  const find = await site(t);
  for (const stage of ["Bootstrapped", "bootstrapped"]) {
    const boot = await find("account executive", { stage });
    assert.deepEqual([boot.total, boot.withoutStage, boot.jobs.map(({ id }) => id)], [1, null, ["j-boot"]]);
  }
  const seed = await find("account executive", { stage: "Seed" });
  assert.equal(seed.total, 1);
  assert.equal(seed.withoutStage, 1);
  assert.ok(seed.jobs.some(({ id }) => id === "j-seed"));
  assert.equal(seed.jobs.find(({ id }) => id === "j-unknown")?.unknownStage, true);
});

test("every allowed-parameter list and description names max_pay and Bootstrapped", async () => {
  assert.doesNotThrow(() => validateParameters(new URLSearchParams("view=jobs&max_pay=160"), "jobs"));
  for (const path of ["/postings", "/api/v1/dashboard/postings"]) {
    const clean = cleanAddress(new URL(`https://ohshi.work${path}?max_pay=160`));
    assert.equal(clean.searchParams.get("max_pay"), "160", path);
  }
  let sent = "";
  const tools = radarTools({ searchJobs: async (params: URLSearchParams) => { sent = params.toString(); return {}; } } as unknown as McpHandlers);
  const tool = tools.find(({ name }) => name === "search_jobs")!;
  assert.ok((tool.inputSchema.properties as Record<string, unknown>).max_pay);
  assert.match(tool.description, /pay/);
  assert.match(JSON.stringify(tool.inputSchema), /Bootstrapped \(only companies that say so themselves\)/);
  await tool.run({ max_pay: 160, stage: "Bootstrapped" });
  const params = new URLSearchParams(sent);
  assert.deepEqual([params.get("max_pay"), params.get("stage"), params.get("limit")], ["160", "Bootstrapped", "30"]);

  assert.match(source("lib/home/postings.ts"), /\["location", "company", "sector", "stage", "min_pay", "max_pay"\]/);
  assert.match(source("lib/home/postings.ts"), /payByHand/);
  assert.match(source("app/api/v1/intelligence/route.ts"), /"max_pay"/);
  assert.match(source("app/api/v1/intelligence/route.ts"), /max_pay: query\.maxPay/);
  assert.match(source("app/api/v1/intelligence/route.ts"), /Bootstrapped \(only companies that say so themselves\)/);
  assert.match(source("app/llms.txt/route.ts"), /Bootstrapped \(only companies that say so themselves\)/);
  assert.match(source("app/llms.txt/route.ts"), /max_pay=160/);
  assert.match(source("lib/agent-pages.ts"), /max_pay=160/);
});
