import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { buildJobSearchSql, parseJobSearch, type JobSearchInput } from "../lib/job-search";
import {
  DAILY_NEURON_LIMIT, INDEX_NEURON_LIMIT, indexJobVectors, meaningModel, meaningText, mixRankings,
  reserveNeurons, worstCaseNeurons, type MeaningModel,
} from "../lib/meaning-search";
import { findJobs, type FindContext } from "../lib/find-jobs";

/** The parts that lib/data.ts gives the search on the site. */
const contextOf = (database: D1Database, model: MeaningModel): FindContext => {
  const plan = async (query: JobSearchInput, columns: string) => buildJobSearchSql(query, columns);
  return { database, model, cache: {}, plan, count: async (query) => {
    const { countSql, bindings } = await plan(query, "jobs.id");
    return Number(await database.prepare(countSql).bind(...bindings).first<number>("total"));
  } };
};
const newestMatch = (params: Record<string, string>) => parseJobSearch(new URLSearchParams(params), { defaultSort: "newest_match" });

const FREE_NEURONS_PER_DAY = 10_000;

/** A stand-in model: climate words point one way, all other text another way. */
function fakeModel() {
  const calls: string[][] = [];
  const model: MeaningModel = {
    async run(_model, { text }) {
      calls.push(text);
      return { data: text.map((value) => Array.from({ length: 384 }, (_, index) =>
        index === (/climate|carbon|emissions/i.test(value) ? 0 : 1) ? 1 : 0.01)) };
    },
  };
  return { model, calls };
}

async function openDatabase(t: { after(fn: () => unknown): void }) {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "meaning" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  for (const statement of (await readFile("drizzle/0024_job_vectors.sql", "utf8")).split("--> statement-breakpoint")) {
    await db.prepare(statement).run();
  }
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, name TEXT, slug TEXT, sector TEXT, industry TEXT, stage TEXT, hiring_score INT)"),
    db.prepare("CREATE TABLE jobs (id TEXT, company_id TEXT, title TEXT, description TEXT, role_family TEXT, location TEXT, employment_type TEXT, status TEXT, first_seen_at TEXT, published_at TEXT, posting_kind TEXT AS ('role'))"),
    db.prepare("CREATE TABLE changes (entity_id TEXT, change_type TEXT, occurred_at TEXT)"),
    db.prepare("INSERT INTO companies VALUES ('c', 'Acme', 'acme', 'Other', 'Not published', 'Not published', 50)"),
    ...([["carbon-ny", "Analyst", "We cut carbon emissions.", "New York"], ["carbon-sf", "Designer", "We cut carbon emissions.", "San Francisco"],
      ["climate-word", "Climate Lead", "We sell software.", "New York"], ["other", "Accountant", "We sell shoes.", "New York"]] as const)
      .map(([id, title, text, place]) => db.prepare(`INSERT INTO jobs VALUES (?, 'c', ?, ?, 'Other', ?, 'Full-time', 'verified_open',
        '2026-12-22T00:00:00.000Z', '2026-12-21T00:00:00.000Z')`).bind(id, title, `<p>${text}</p>`, place)),
  ]);
  return db;
}

test("the free allowance is a hard stop, also for calls at the same moment", async (t) => {
  const db = await openDatabase(t);
  const day = new Date("2026-12-22T23:59:00Z");
  const answers = await Promise.all(Array.from({ length: 20 }, () => reserveNeurons(db, 1_000, DAILY_NEURON_LIMIT, day)));
  assert.equal(answers.filter(Boolean).length, 8);
  assert.equal(await reserveNeurons(db, 1, DAILY_NEURON_LIMIT, day), false);
  assert.equal(await reserveNeurons(db, 1, DAILY_NEURON_LIMIT, new Date("2026-12-23T00:00:00Z")), true);
  assert.equal(await reserveNeurons(db, Number.NaN, DAILY_NEURON_LIMIT, day), false);
  assert.equal(await reserveNeurons(db, DAILY_NEURON_LIMIT + 1, DAILY_NEURON_LIMIT, new Date("2026-12-24T00:00:00Z")), false);
  assert.ok(INDEX_NEURON_LIMIT < DAILY_NEURON_LIMIT && DAILY_NEURON_LIMIT < FREE_NEURONS_PER_DAY);
  // Even if every token of 4,000 postings is used, one day is enough.
  assert.ok(worstCaseNeurons(Array.from({ length: 4_000 }, () => "x".repeat(2_000))) < INDEX_NEURON_LIMIT);
});

test("jobs are read once, again when the text changes, and dropped when they close", async (t) => {
  const db = await openDatabase(t);
  const { model, calls } = fakeModel();
  // The refresh writes this event in the same transaction as the new text.
  const updated = (id: string) => db.prepare("INSERT INTO changes VALUES (?, 'job_updated', ?)").bind(id, new Date().toISOString()).run();
  assert.deepEqual(await indexJobVectors(db, model, 3), { indexed: 3, not_indexed_yet: 1, stopped: null });
  assert.deepEqual(await indexJobVectors(db, model, 3), { indexed: 1, not_indexed_yet: 0, stopped: null });
  assert.equal((await indexJobVectors(db, model, 3)).indexed, 0);
  assert.equal(calls.length, 2);
  await db.prepare("UPDATE jobs SET description='<p>We now sell boots.</p>' WHERE id='other'").run();
  await updated("other");
  assert.equal((await indexJobVectors(db, model, 3)).indexed, 1);
  assert.equal((await indexJobVectors(db, model, 3)).indexed, 0);
  await db.prepare("UPDATE jobs SET status='verified_closed' WHERE id='other'").run();
  await indexJobVectors(db, model, 3);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM job_vectors").first<{ n: number }>())?.n, 3);

  // With the share for postings used up, the model is not called.
  await db.prepare("UPDATE jobs SET title='Senior Analyst' WHERE id='carbon-ny'").run();
  await updated("carbon-ny");
  await db.prepare("UPDATE ai_free_usage SET neurons=?").bind(INDEX_NEURON_LIMIT).run();
  const before = calls.length;
  assert.deepEqual(await indexJobVectors(db, model, 3), { indexed: 0, not_indexed_yet: 0, stopped: "free_allowance_reserved" });
  assert.equal(calls.length, before);
});

test("meaning adds jobs that the words miss, and never breaks an exact limit", async (t) => {
  const db = await openDatabase(t);
  const { model, calls } = fakeModel();
  await indexJobVectors(db, model, 10);
  const search = async (ask: MeaningModel, filters: Record<string, string> = {}) => (await findJobs(contextOf(db, ask),
    newestMatch({ q: "climate", ...filters }), { sentence: "climate", addCloseMeaning: true })).jobs;
  const everywhere = await search(model);
  assert.deepEqual(everywhere?.[0], { id: "climate-word", matchedBy: "words and meaning" });
  assert.deepEqual(everywhere?.slice(1, 3).map((job) => [job.id, job.matchedBy]).sort(), [["carbon-ny", "meaning"], ["carbon-sf", "meaning"]]);
  assert.equal((await search(model, { location: "New York" }))?.some((job) => job.id === "carbon-sf"), false);

  // An error, or no allowance left, means "use the words".
  const wordsOnly = [{ id: "climate-word" }];
  assert.deepEqual(await search({ run: async () => { throw new Error("down"); } }), wordsOnly);
  assert.deepEqual(await search({ run: async () => ({ data: [[1, 2]] }) }), wordsOnly);
  await db.prepare("UPDATE ai_free_usage SET neurons=?").bind(DAILY_NEURON_LIMIT).run();
  const before = calls.length;
  assert.deepEqual(await search(model), wordsOnly);
  assert.equal(calls.length, before);
});

test("the off switch, the text that is read, and the mix of two rankings", () => {
  const { model } = fakeModel();
  assert.equal(meaningModel({}), null);
  assert.equal(meaningModel({ AI: model, MEANING_SEARCH: "OFF" }), null);
  assert.equal(meaningModel({ AI: model }), model);
  const text = meaningText({ title: "Analyst", companyName: "Acme", description: `<p>We cut carbon.</p>${"Perks. ".repeat(200)}<h2>What you'll do</h2><p>Model supply chains.</p>` });
  assert.match(text, /^Analyst at Acme\. We cut carbon\./);
  assert.match(text, /Model supply chains/);
  assert.ok(text.length < 1_100);
  assert.deepEqual(mixRankings(["a", "b"], ["b", "c"]).map((job) => job.id), ["b", "a", "c"]);
});

// Above 20,000 open jobs the first version read the numbers of only some jobs, and fell back to words.
test("a site with more jobs than one page of numbers is searched in full", async (t) => {
  const db = await openDatabase(t);
  const { model } = fakeModel();
  await indexJobVectors(db, model, 10);
  // 6,000 jobs that are closer to the wish than carbon-sf, all in Boston.
  const perfect = btoa(String.fromCharCode(127) + String.fromCharCode(0).repeat(383));
  const many = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<6000)";
  await db.batch([
    db.prepare(`${many} INSERT INTO jobs SELECT 'bulk-'||i, 'c', 'Engineer', '', 'Other', 'Boston', 'Full-time', 'verified_open',
      '2026-12-22T00:00:00.000Z', '2026-12-21T00:00:00.000Z' FROM n`),
    db.prepare(`${many} INSERT INTO job_vectors (job_id, source_key, vector) SELECT 'bulk-'||i, '1:0:Engineer', ? FROM n`).bind(perfect),
  ]);
  let reads = 0;
  const counted = new Proxy(db, { get(target, key) {
    if (key === "prepare") return (sql: string) => { if (/FROM job_vectors/.test(sql)) reads += 1; return target.prepare(sql); };
    const value = target[key as keyof D1Database];
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const context = contextOf(counted, model);
  const search = async (filters: Record<string, string>) => (await findJobs(context, newestMatch({ q: "climate", limit: "100", ...filters }),
    { sentence: "climate", addCloseMeaning: true })).jobs;
  // Two searches at the same moment share one load: 6,004 jobs, so two pages.
  const [boston, sanFrancisco] = await Promise.all([search({ location: "Boston" }), search({ location: "San Francisco" })]);
  assert.equal(reads, 2);
  assert.equal(boston.filter((job) => job.id.startsWith("bulk-")).length, 100);
  // Its rank is below the 2,000 closest jobs, so only the filtered list can find it.
  assert.deepEqual(sanFrancisco, [{ id: "carbon-sf", matchedBy: "meaning" }]);
});
