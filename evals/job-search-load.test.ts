import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { buildJobSearchSql, JOBS_SEARCH_INDEX, parseJobSearch } from "../lib/job-search";

// On 23 December 2026 a few searches and page loads overloaded the live database:
// each search read the posting text of every job several times.
test("a search reads the search index, never the job rows with the posting text", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "load" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  const columns = /ON jobs\(([^)]+)\)/.exec(JOBS_SEARCH_INDEX)![1].split(",").map((name) => name.trim());
  await db.batch([
    db.prepare(`CREATE TABLE jobs (id TEXT PRIMARY KEY, ${columns.filter((name) => name !== "id").join(", ")}, description TEXT)`),
    db.prepare("CREATE INDEX jobs_company_idx ON jobs(company_id, status)"),
    db.prepare("CREATE TABLE companies (id TEXT PRIMARY KEY, name, slug, sector, industry, stage, hiring_score)"),
    db.prepare("CREATE TABLE company_investors (company_id, investor_source_id)"),
    db.prepare("CREATE TABLE investor_sources (id TEXT PRIMARY KEY, name)"),
    db.prepare(JOBS_SEARCH_INDEX),
  ]);
  const requests: Array<Record<string, string>> = [
    {}, { q: "chief of staff" }, { q: "engineer", sort: "posted" }, { sort: "comp_high" }, { sort: "company" }, { sort: "loc" }, { sort: "recent" },
    { role_family: "GTM", remote_status: "onsite", has_pay: "true", employment_type: "Internship", provider: "ashby", investor: "a16z" },
    { location: "Berlin", stage: "Seed", sector: "Fintech", new_since: "2026-12-01", posted_since: "2026-12-01" },
    { visa: "not_stated", hide_no_sponsorship: "true", hide_us_persons_only: "true", max_years: "3" },
    { status: "all", q: "designer" }, { country: "us" }, { posting_kind: "role" }, { posting_kind: "pitch" },
  ];
  for (const request of requests) {
    const plan = buildJobSearchSql(parseJobSearch(new URLSearchParams(request)), "jobs.id, COUNT(*) OVER () AS total", ["New York"]);
    for (const [sql, bindings] of [[plan.countSql, plan.bindings], [plan.dataSql, [...plan.bindings, 10, 0]]] as const) {
      const steps = (await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...bindings).all<{ detail: string }>()).results.map((step) => step.detail);
      const jobs = steps.filter((step) => /\bjobs\b/.test(step));
      assert.ok(jobs.length === 1 && /COVERING INDEX jobs_search_v2_idx/.test(jobs[0]), `${JSON.stringify(request)}: ${steps.join(" | ")}`);
    }
  }
  assert.ok((await readFile("drizzle/0029_posting_kind.sql", "utf8")).replace(/[`\s]/g, "").includes(`jobs_search_v2_idx`));
});

// Each term once repeated the whole clean-up of the job text; 12 terms took 1.8 s on 51,000 jobs.
test("a search cleans up the text of a job once, however many words it has", () => {
  const cleanUps = (q: string) => buildJobSearchSql(parseJobSearch(new URLSearchParams({ q, sort: "newest_match" })), "jobs.id").dataSql.split("REPLACE(").length;
  assert.equal(cleanUps("recruiter or talent partner or sales development representative or designer"), cleanUps("chief of staff"));
});
