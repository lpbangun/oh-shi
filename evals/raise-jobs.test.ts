import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { addOpenJobs, HAS_JOBS } from "../lib/raise-jobs";

test("a raise gets the open jobs of the company with the same domain, never of a namesake", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "raise-jobs" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, name TEXT, domain TEXT)"),
    db.prepare("CREATE TABLE raises (id TEXT, company_domain TEXT)"),
    db.prepare("CREATE TABLE jobs (id TEXT, company_id TEXT, title TEXT, location TEXT, status TEXT, posting_kind TEXT, published_at TEXT, first_seen_at TEXT)"),
    db.prepare("INSERT INTO companies VALUES ('a','Mural','mural.example'),('b','Mural','other.example')"),
    db.prepare("INSERT INTO raises VALUES ('r1','mural.example'),('r2',NULL),('r3','unknown.example')"),
  ]);
  const add = db.prepare("INSERT INTO jobs VALUES (?,?,?,'New York',?,?,?,'2026-12-01')");
  await db.batch([
    add.bind("1", "a", "Oldest", "verified_open", "role", "2026-12-01"),
    add.bind("2", "a", "Newest", "verified_open", "role", "2026-12-20"),
    add.bind("3", "a", "Third", "verified_open", "role", "2026-12-10"),
    add.bind("4", "a", "Second", "verified_open", "role", "2026-12-15"),
    add.bind("5", "a", "Closed", "verified_closed", "role", "2026-12-21"),
    add.bind("6", "a", "General application", "verified_open", "open_application", "2026-12-22"),
    add.bind("7", "b", "Namesake job", "verified_open", "role", "2026-12-23"),
  ]);
  const [mural, noDomain, unknown] = await addOpenJobs(db, [
    { name: "Mural", companyDomain: "mural.example" }, { name: "Mural", companyDomain: null }, { name: "Unknown", companyDomain: "unknown.example" },
  ]);
  assert.equal(mural.jobs.count, 4);
  assert.deepEqual(mural.jobs.newest.map((job) => job.title), ["Newest", "Second", "Third"]);
  assert.equal(noDomain.jobs.count, 0);
  assert.equal(unknown.jobs.count, 0);
  const { results } = await db.prepare(`SELECT r.id FROM raises r WHERE ${HAS_JOBS}`).all<{ id: string }>();
  assert.deepEqual(results.map((row) => row.id), ["r1"]);

  // The cost follows the companies that raised, not all open jobs of the site.
  await db.batch([
    db.prepare("CREATE INDEX companies_domain_idx ON companies(domain)"),
    db.prepare("CREATE INDEX jobs_company_idx ON jobs(company_id, status)"),
    db.prepare("CREATE INDEX jobs_search_idx ON jobs(status, published_at, id, company_id, title, location, first_seen_at, posting_kind)"),
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
      INSERT INTO jobs SELECT 'other-' || i, 'b', 'Other', 'New York', 'verified_open', 'role', '2026-12-02', '2026-12-01' FROM n`),
  ]);
  const again = await db.prepare(`SELECT r.id FROM raises r WHERE ${HAS_JOBS}`).all();
  assert.equal(again.results.length, 1);
  assert.ok(again.meta.rows_read < 100, `${again.meta.rows_read} rows read`);
  let read = 0;
  const counted = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ all: async () => {
    const page = await db.prepare(sql).bind(...values).all();
    read += page.meta.rows_read;
    return page;
  } }) }) } as unknown as D1Database;
  assert.equal((await addOpenJobs(counted, [{ companyDomain: "mural.example" }]))[0].jobs.count, 4);
  assert.ok(read > 0 && read < 100, `${read} rows read`);
});
