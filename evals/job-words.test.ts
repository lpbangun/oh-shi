import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { buildJobSearchSql, JOB_WORDS_SQL, JOBS_BY_ID_INDEX, JOBS_SEARCH_INDEX, parseJobSearch } from "../lib/job-search";

// On 28 December 2026 two new searches a second overloaded the live database:
// each one read every open job to find a word. The word index gives the candidates.
const JOBS = [
  ["Senior Nurse (Night Shift)", "Boston"], ["Nursery Teacher", "Austin"], ["GTM Engineer", "New York"], ["Go-to-Market Lead", "Remote"],
  ["Chief of Staff", "Toronto"], ["Member of Technical Staff", "Seattle"], ["Développeur / Développeuse", "Montréal"], ["C++ Engineer, R&D", "Québec"],
  ["Development Manager", "Denver"], ["PM, Payments", "Chicago"], ["Sales Associate", "Boston"], ["Salesforce Admin", "Boston"], ["Machine-Learning Engineer", "Remote"],
  ["#Ops_Lead", "Atlanta"], ["AI/ML Researcher", "Boston"], ["Designer|UX", "Austin"],
];

async function database(t: { after: (done: () => Promise<void>) => void }, name: string) {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: name } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  const columns = /ON jobs\(([^)]+)\)/.exec(JOBS_SEARCH_INDEX)![1].split(",").map((column) => column.trim());
  await db.batch([
    db.prepare(`CREATE TABLE jobs (id TEXT PRIMARY KEY, ${columns.filter((column) => column !== "id").join(", ")}, description TEXT)`),
    db.prepare("CREATE INDEX jobs_company_idx ON jobs(company_id, status)"),
    db.prepare("CREATE TABLE companies (id TEXT PRIMARY KEY, name, slug, sector, industry, stage, hiring_score)"),
    db.prepare(JOBS_SEARCH_INDEX),
  ]);
  return db;
}
const addCompany = (db: D1Database, id: string, name = `Company ${id}`) =>
  db.prepare("INSERT INTO companies VALUES (?, ?, ?, 'Health', 'Care software', 'Seed', 1)").bind(id, name, id);
const addJob = (db: D1Database, id: string, title: string, location = "Boston", company = "a", status = "verified_open") =>
  db.prepare("INSERT INTO jobs (id, status, company_id, title, role_family, location, employment_type) VALUES (?, ?, ?, ?, 'Other', ?, 'Full time')")
    .bind(id, status, company, title, location);
const words = async (db: D1Database, match: string) =>
  (await db.prepare("SELECT job_id AS id FROM job_words WHERE job_words MATCH ? ORDER BY job_id").bind(match).all<{ id: string }>()).results.map(({ id }) => id);

test("the SQL file for the live database is the SQL in the code", async () => {
  const file = (await readFile("drizzle/0040_job_words.sql", "utf8")).split("--> statement-breakpoint")
    .map((sql) => sql.replace(/^--.*\n/gm, "").trim().replace(/;$/, ""));
  assert.deepEqual(file, [JOBS_BY_ID_INDEX, ...JOB_WORDS_SQL]);
});

test("the database keeps the word index equal to the jobs", async (t) => {
  const db = await database(t, "words-sync");
  // Jobs from before the index are filled in, and to fill them again adds nothing.
  await db.batch([addCompany(db, "a"), addJob(db, "old", "Welder")]);
  for (let run = 0; run < 2; run += 1) await db.batch([JOBS_BY_ID_INDEX, ...JOB_WORDS_SQL].map((sql) => db.prepare(sql)));
  assert.deepEqual(await words(db, "welder"), ["old"]);
  await db.batch([addJob(db, "new", "Nurse"), addJob(db, "early", "Pilot", "Boston", "b")]);
  assert.deepEqual(await words(db, "nurse"), ["new"]);
  assert.deepEqual(await words(db, "pilot"), []);
  await addCompany(db, "b", "Skyline").run();
  assert.deepEqual(await words(db, "pilot skyline"), ["early"]);
  await db.prepare("UPDATE jobs SET title='Surgeon' WHERE id='new'").run();
  assert.deepEqual([await words(db, "nurse"), await words(db, "surgeon")], [[], ["new"]]);
  await db.prepare("UPDATE companies SET name='Cloudhouse' WHERE id='b'").run();
  assert.deepEqual([await words(db, "skyline"), await words(db, "cloudhouse")], [[], ["early"]]);
  await db.prepare("DELETE FROM jobs WHERE id='old'").run();
  assert.deepEqual(await words(db, "welder"), []);
});

test("a search with the word index finds the same jobs as one that reads every job", async (t) => {
  const db = await database(t, "words-same");
  await db.batch([JOBS_BY_ID_INDEX, ...JOB_WORDS_SQL].map((sql) => db.prepare(sql)));
  await db.batch([addCompany(db, "a"), addCompany(db, "b", "Notion & Friends"), ...JOBS.map(([title, location], index) =>
    addJob(db, `j${index}`, title, location, index % 3 ? "a" : "b", index % 5 ? "verified_open" : "verified_closed"))]);
  const run = async (request: Record<string, string>, wordsIn: "all" | "title" | "title_and_company", hasWordIndex: boolean, explain = false) => {
    const plan = buildJobSearchSql({ ...parseJobSearch(new URLSearchParams(request)), wordsIn }, "jobs.id", [], [], null, hasWordIndex);
    const found = (await db.prepare(plan.dataSql).bind(...plan.bindings, 50, 0).all<{ id: string }>()).results.map(({ id }) => id);
    const steps = !explain ? [] : (await db.prepare(`EXPLAIN QUERY PLAN ${plan.dataSql}`).bind(...plan.bindings, 50, 0).all<{ detail: string }>()).results.map(({ detail }) => detail);
    return { found, steps };
  };
  let hits = 0;
  for (const q of ["nurse", "gtm", "go to market", "chief of staff", "mts", "développeur", "montréal", "c", "r d", "dev", "pm", "sales", "machine learning",
    "ai", "ops", "lead", "designer or ux", "notion", "notion friends", "care", "health", "québec", "full time", "nurse boston or engineer remote", "staff other"]) {
    for (const wordsIn of ["all", "title", "title_and_company"] as const) for (const status of ["verified_open", "all"]) {
      const [fast, slow] = [await run({ q, status }, wordsIn, true), await run({ q, status }, wordsIn, false)];
      assert.deepEqual(fast.found, slow.found, `${q}, ${wordsIn}, ${status}`);
      hits += slow.found.length;
    }
  }
  assert.ok(hits > 100, `only ${hits} jobs compared`);
  const { steps } = await run({ q: "nurse" }, "title", true, true);
  assert.ok(steps.some((step) => /COVERING INDEX jobs_by_id_idx \(id=\?/.test(step)), steps.join(" | "));
  assert.ok(steps.some((step) => /VIRTUAL TABLE/.test(step)), steps.join(" | "));
});
