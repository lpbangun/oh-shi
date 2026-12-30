import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { buildJobSearchSql, parseJobSearch } from "../lib/job-search";
import { parseNaturalLanguageJobSearch } from "../lib/natural-language-job-search";
import { compactJob, radarTools, handleMcpMessage, type McpHandlers } from "../lib/radar/mcp";

const NOW = new Date("2026-12-22T21:00:00.000Z");
const parse = (q: string) => parseNaturalLanguageJobSearch(q, NOW).filters;

const JOBS: Array<[title: string, company: string, family: string, location: string, published: string | null]> = [
  ["Incident Operations Commander", "Alpaca", "Operations", "Remote - US", "2026-10-13"],
  ["Deal Operations Analyst", "Harvey", "Operations", "Chicago", "2026-12-14"],
  ["Chief Engineer, Member of Staff", "Harvey", "Engineering", "Chicago", "2026-12-14"],
  ["Special Projects, Office of the Chief of Staff", "Harper", "Operations", "San Francisco", "2026-11-03"],
  ["Chief of Staff", "Vetcove", "Operations", "New York, NY", "2026-12-21"],
  ["Business Development Representative", "Lance", "GTM", "New York City", "2026-12-20"],
  ["Sales Development Representative", "Harvey", "GTM", "New York", "2026-10-21"],
  ["Account Executive", "Ramp", "GTM", "New York", "2026-12-21"],
  ["Product Specialist, Ramps", "Mesh", "Product", "New York", "2026-12-21"],
  ["Backend Engineer", "Mesh", "Engineering", "Remote - US", null],
  ["Robotics Engineering Intern", "Mesh", "Engineering", "Boston", null],
  ["Engineer, Internal Tools", "Mesh", "Engineering", "Boston", null],
];

test("job search ranks real titles first, inside D1's limits", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "relevance" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB");
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, name TEXT, slug TEXT, sector TEXT, industry TEXT, stage TEXT, hiring_score INT)"),
    db.prepare("CREATE TABLE jobs (id TEXT, company_id TEXT, title TEXT, role_family TEXT, location TEXT, employment_type TEXT, status TEXT, first_seen_at TEXT, published_at TEXT, posting_kind TEXT AS ('role'))"),
    ...[...new Set(JOBS.map((job) => job[1]))].map((name) =>
      db.prepare("INSERT INTO companies VALUES (?, ?, ?, 'Other', 'Not published', ?, 50)").bind(name, name, name.toLowerCase(), name === "Harvey" ? "Series D" : "Not published")),
    ...JOBS.map(([title, company, family, location, published], index) =>
      db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, 'Full-time', 'verified_open', '2026-12-22T00:00:00.000Z', ?)")
        .bind(`job-${index}`, company, title, family, location, published && `${published}T12:00:00.000Z`)),
  ]);
  const find = async (query: Record<string, string>) => {
    const plan = buildJobSearchSql(parseJobSearch(new URLSearchParams(query)), "jobs.title");
    const [count, rows] = await Promise.all([
      db.prepare(plan.countSql).bind(...plan.bindings).first<{ total: number }>(),
      db.prepare(plan.dataSql).bind(...plan.bindings, 20, 0).all<{ title: string }>(),
    ]);
    assert.equal(count?.total, rows.results.length);
    return rows.results.map((row) => row.title);
  };

  assert.deepEqual((await find({ q: "chief of staff" })).sort(), ["Chief of Staff", "Special Projects, Office of the Chief of Staff"]);
  assert.deepEqual(await find({ q: "chief of staff in NYC" }), ["Chief of Staff"]);
  assert.equal((await find({ q: "find me the best opportunities" })).length, JOBS.length);
  // Same job, two names; the asked name comes first.
  assert.deepEqual(await find({ q: "sales development representative" }), ["Sales Development Representative", "Business Development Representative"]);
  assert.equal((await find({ q: "SDR" })).length, 2);
  assert.equal((await find({ q: "ramp" }))[0], "Account Executive");
  assert.deepEqual((await find({ q: "chief of staff or backend engineer" })).length, 3);
  assert.equal((await find({ q: "engineering jobs" })).length, 4);
  // published_at, not first_seen_at: every row here was first seen today.
  assert.deepEqual((await find({ posted_since: "2026-12-19", role_family: "GTM" })).sort(), ["Account Executive", "Business Development Representative"]);
  assert.equal((await find({ stage: "Series D" })).length, 3);
  // Most boards label these jobs "FullTime" or nothing; "Internal" is not an intern.
  assert.deepEqual(await find({ q: "engineering intern" }), ["Robotics Engineering Intern"]);
  // Best match first, then newest: the older exact title still leads.
  assert.deepEqual(await find({ q: "sales development representative", sort: "newest_match" }), ["Sales Development Representative", "Business Development Representative"]);
  assert.deepEqual((await find({ role_family: "GTM", sort: "newest_match" }))[0], "Account Executive");
  // D1 refused this one before: "LIKE or GLOB pattern too complex".
  await find({ q: "data engineer, account executive, finance or legal counsel, office manager, mechanical engineer or nurse jobs, plus analytics, partnerships, community and customer success manager in Boston", location: "a very long place name that is longer than the fifty bytes D1 allows" });
  await find({ q: "o'brien \"); DROP TABLE jobs; -- % _ é 日本" });
});

test("natural-language search reads titles, stages, places and posting dates", () => {
  assert.equal(parse("chief of staff").q, "chief of staff");
  assert.equal(parse("chief of staff").role_family, null);
  assert.equal(parse("sales development representative").role_family, null);
  assert.equal(parse("sales jobs").role_family, "GTM");
  assert.equal(parse("GTM associate New York").q, "GTM associate");
  assert.equal(parse("GTM associate New York").location, "New York");
  const week = parse("best startup jobs posted in the last 7 days");
  assert.equal(week.q, null);
  assert.equal(week.new_since, null);
  assert.equal(week.posted_since, "2026-12-15T21:00:00.000Z");
  const stage = parse("remote founding engineer at seed fintech");
  assert.equal(stage.stage, "Seed");
  assert.equal(stage.company, null);
  assert.deepEqual([stage.q, stage.role_family], ["founding", "Engineering"]);
  assert.equal(parse("engineer at Cognition").company, "Cognition");
});

test("an agent's search looks back 14 days unless it names a period", () => {
  const ask = (query: Record<string, string>) => parseJobSearch(new URLSearchParams(query), { defaultPostedDays: 14, defaultSort: "newest_match" });
  const age = (iso: string | null) => Math.round((Date.now() - Date.parse(iso!)) / 86_400_000);
  const plain = ask({ q: "chief of staff" });
  assert.equal(age(plain.postedSince), 14);
  assert.equal(plain.usedDefaultPeriod, true);
  assert.equal(plain.sort, "newest_match");
  assert.equal(ask({ posted_within_days: "0" }).postedSince, null);
  assert.equal(age(ask({ posted_within_days: "3" }).postedSince), 3);
  assert.equal(ask({ q: "sales jobs posted in the last 7 days" }).usedDefaultPeriod, false);
  assert.equal(ask({ new_since: "2026-12-01" }).postedSince, null);
  assert.equal(parseJobSearch(new URLSearchParams({ q: "chief of staff" })).postedSince, null, "the website and the API keep every job");
  assert.throws(() => ask({ posted_since: "2026-12-01", posted_within_days: "3" }));
});

test("MCP answers stay small and tools are marked read-only", async () => {
  const job = compactJob({ id: "j", title: "Chief of Staff", location: "New York", remoteStatus: "Hybrid", compensation: "See posting",
    canonicalUrl: "https://example.com/j", firstSeenAt: "2026-12-22T00:00:00.000Z", publishedAt: "2026-12-21T00:00:00.000Z",
    company: { name: "Acme", domain: "acme.com", stage: "Not published" } });
  assert.equal(job.pay, null);
  assert.equal(job.stage, null);
  assert.ok(JSON.stringify(job).length < 500);
  const tools = radarTools({ getJob: async () => ({}) } as unknown as McpHandlers);
  const listed = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, tools) as { result: { tools: Array<{ name: string; title: string; annotations: { readOnlyHint: boolean } }> } };
  assert.ok(listed.result.tools.some((tool) => tool.name === "get_job"));
  assert.ok(listed.result.tools.every((tool) => tool.annotations.readOnlyHint && tool.title && tool.title !== tool.name));
});
