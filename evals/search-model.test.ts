import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Miniflare } from "miniflare";
import { DAILY_NEURON_LIMIT } from "../lib/meaning-search";
import { askSearchModel, candidateLine, pickedJobs, readingToSearch, TEST_NEURON_LIMIT, USD_PER_NEURON } from "../lib/search-model";

async function openDatabase(t: TestContext) {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "search-model" } });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  await database.prepare("CREATE TABLE ai_free_usage (day TEXT PRIMARY KEY NOT NULL, neurons REAL NOT NULL)").run();
  return database;
}
const ask = { system: "s".repeat(1_000), user: "u".repeat(5_000), effort: "none", answerTokens: 80 } as const;

test("the approved search test cannot cost more than $0.06, whatever the model answers", async (t) => {
  assert.ok(TEST_NEURON_LIMIT * USD_PER_NEURON < 0.06 && TEST_NEURON_LIMIT < DAILY_NEURON_LIMIT);
  const database = await openDatabase(t);
  let calls = 0;
  const failing = { run: async () => { calls += 1; throw new Error("timeout"); } };
  for (let index = 0; index < 300; index += 1) await askSearchModel({ database, model: failing }, ask);
  const before = calls;
  const last = await askSearchModel({ database, model: failing }, ask);
  assert.equal(last.stopped, "test limit reached");
  assert.equal(calls, before, "no call after the limit");
  const used = await database.prepare("SELECT MAX(neurons) AS n FROM ai_free_usage").first<number>("n");
  assert.ok(used! <= TEST_NEURON_LIMIT);
});

test("the booking of a call is corrected with the real use, and stops with the free neurons of the day", async (t) => {
  const database = await openDatabase(t);
  const sent: Array<Record<string, unknown>> = [];
  const model = { run: async (_: string, input: Record<string, unknown>) => { sent.push(input); return { choices: [{ message: { content: '{"jobs":[2,1]}' } }], usage: { prompt_tokens: 1_000, completion_tokens: 10, neurons: 28 } }; } };
  const answer = await askSearchModel({ database, model }, ask);
  assert.deepEqual([answer.json, answer.neurons, answer.stopped], [{ jobs: [2, 1] }, 28, undefined]);
  assert.equal(sent[0].reasoning_effort, "none");
  const rows = (await database.prepare("SELECT neurons FROM ai_free_usage").all<{ neurons: number }>()).results;
  assert.equal(rows.length, 2);
  assert.ok(rows.every(({ neurons }) => Math.abs(neurons - 28) < 0.01));
  await database.prepare("UPDATE ai_free_usage SET neurons = ? WHERE day <> 'search-model-test'").bind(DAILY_NEURON_LIMIT).run();
  assert.match((await askSearchModel({ database, model }, ask)).stopped!, /free neurons/);
  assert.equal(sent.length, 1);
});

test("a reading becomes search rules, and unknown values are left out", () => {
  const { params, wish } = readingToSearch({ titles: ["Data Engineer", 4, "ETL Developer"], location: "Denver", country: "mars", employment_type: "Contract", max_years: -1, min_pay: 120, entry_level: true, company_field: "healthcare" });
  assert.equal(params.toString(), "employment_type=Contract&location=Denver&min_pay=120&entry_level=true");
  assert.deepEqual([wish.q, wish.topic], ["Data Engineer or ETL Developer", "healthcare"]);
  assert.equal(readingToSearch(null).wish.q, null);
  assert.deepEqual(pickedJobs({ jobs: [3, "1", 3, 9] }, ["a", "b", "c"]), ["c", "a"]);
  assert.equal(pickedJobs({ answer: 1 }, ["a"]), null);
  const line = candidateLine({ id: "1", title: "Nurse", location: "Ohio", remoteStatus: "Remote", employmentType: "Contract", compensation: "$90K", publishedAt: "2026-12-20T00:00:00Z", description: "<p>Care\nfirst</p>" }, Date.parse("2026-12-26T00:00:00Z"));
  assert.equal(line, "Nurse | ? | Ohio, Remote | Contract | $90K | ? years | 6 days | Care first");
});
