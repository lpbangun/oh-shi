import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { DECISION_MODEL } from "../lib/decision-model";
import { worthChecking } from "../lib/home/postings-shared";
import { recordSpend } from "../lib/radar/store";
import { bookCheck, DAY_LIMIT_USD, findMisfits, jobFacts, MONTH_LIMIT_USD, VISITOR_CHECKS, visitorMayCheck } from "../lib/search-check";
import type { Job } from "../lib/types";

const env = { LLM_API_KEY: "sk-or-test" };
const job = (id: string, over: Partial<Job> = {}) => ({
  id, title: "Data Engineer", location: "New York", remoteStatus: "Hybrid", employmentType: "See posting", compensation: "See posting",
  description: "", company: { name: "Acme", sector: "Other", stage: "Not published" }, ...over,
}) as Job;

async function database(t: { after(fn: () => unknown): void }) {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "search-check" },
  });
  t.after(() => miniflare.dispose());
  return await miniflare.getD1Database("DB") as unknown as D1Database;
}
const spent = async (db: D1Database) => (await db.prepare("SELECT run_key, provider, usd_micro, units FROM spend_ledger ORDER BY run_key").all()).results;
const reply = (answers: Record<string, unknown>, cost = 0.0005) => {
  const calls: Array<{ model: string; state: { person_wants: string; jobs: Record<string, unknown> }; questions: Record<string, unknown> }> = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    return Response.json({ answers, usage: { cost } });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
};

test("the check names only the jobs that the model says do not fit, and books the real cost", async (t) => {
  const db = await database(t);
  const { calls, fetcher } = reply({ job_1: { noul: 0.9 }, job_2: { noul: 0.1 }, job_3: { type: "refusal" } });
  const now = new Date("2026-12-26T10:00:00Z");
  const jobs = [job("a"), job("b"), job("c"), job("d")];
  assert.deepEqual(await findMisfits({ database: db, env, fetcher }, "data engineer in health", jobs, now), ["b"], "no answer is not a no");
  assert.equal(calls.length, 1, "one call for the whole list");
  assert.equal(calls[0].model, DECISION_MODEL.id);
  assert.equal(calls[0].state.person_wants, "data engineer in health");
  assert.deepEqual(Object.keys(calls[0].questions), ["job_1", "job_2", "job_3", "job_4"]);
  assert.deepEqual(await spent(db), [{ run_key: "search-check:2026-12-26", provider: DECISION_MODEL.id, usd_micro: 500, units: 1 }]);
  await findMisfits({ database: db, env, fetcher }, "data engineer in health", jobs, now);
  assert.equal(calls.length, 1, "the same search is not paid twice");
});

test("without a key, a switch, an answer or money, the search stays as it is", async (t) => {
  const db = await database(t);
  const { calls, fetcher } = reply({ job_1: { noul: 0 } });
  const ask = (settings: Record<string, string>, sentence: string, use = fetcher) => findMisfits({ database: db, env: settings, fetcher: use }, sentence, [job("a")]);
  assert.equal(await ask({}, "no key at all"), null);
  assert.equal(await ask({ LLM_API_KEY: "off" }, "key is off here"), null);
  assert.equal(await ask({ ...env, PAID_STEPS_OFF: "search-check" }, "step is off here"), null);
  assert.equal(await ask({ ...env, PAID_STEPS_OFF: "llm" }, "all ai is off"), null);
  assert.equal(await ask({ ...env, PAID_MONTHLY_CAP_USD: "0" }, "no money at all"), null);
  assert.equal(calls.length, 0);
  assert.equal(await ask(env, "the model is down", (async () => new Response("no", { status: 503 })) as unknown as typeof fetch), null);
  assert.equal((await spent(db))[0].usd_micro, 0, "a refused call is not billed");
  assert.equal(await ask(env, "the model is slow", (async () => { throw new Error("timeout"); }) as unknown as typeof fetch), null);
  assert.ok(Number((await spent(db))[0].usd_micro) > 0, "a lost call may have cost money, so its booking stays");
});

test("the limits of the day, the month and all AI calls hold, also for searches at the same time", async (t) => {
  assert.deepEqual([MONTH_LIMIT_USD, DAY_LIMIT_USD], [0.5, 0.05], "approved on 2026-12-26; a higher limit needs a new approval");
  const db = await database(t);
  const limits = { month: 0.5, day: 0.05, llm: 3, total: 5 };
  const at = (day: string) => new Date(`2026-12-${day}T10:00:00Z`);
  const same = await Promise.all(Array.from({ length: 10 }, () => bookCheck(db, 0.01, limits, at("01"))));
  assert.equal(same.filter(Boolean).length, 5);
  let booked = 5;
  for (let day = 2; day <= 20; day += 1) for (let call = 0; call < 5; call += 1) booked += Number(await bookCheck(db, 0.01, limits, at(String(day).padStart(2, "0"))));
  assert.equal(booked, 50, "$0.50 a month");
  assert.equal(await bookCheck(db, 0.01, limits, new Date("2027-01-01T00:00:00Z")), true, "a new month starts at zero");
  await recordSpend(db, "radar:other-job", [{ kind: "llm", provider: "deepseek", usd: 2.995, units: 1 }], new Date("2027-02-01T00:00:00Z"));
  assert.equal(await bookCheck(db, 0.01, limits, new Date("2027-02-01T00:00:00Z")), false, "money of other AI jobs counts");
});

test("one visitor cannot use the checks of everybody", () => {
  const day = new Date("2026-12-26T10:00:00Z");
  for (let call = 0; call < VISITOR_CHECKS; call += 1) assert.equal(visitorMayCheck("1.1.1.1", day), true);
  assert.equal(visitorMayCheck("1.1.1.1", day), false);
  assert.equal(visitorMayCheck("2.2.2.2", day), true);
  assert.equal(visitorMayCheck("1.1.1.1", new Date("2026-12-27T00:00:00Z")), true);
});

test("an unknown fact is left out, and short searches are not checked", () => {
  const facts = JSON.parse(JSON.stringify(jobFacts(job("a"))));
  assert.deepEqual(facts, { title: "Data Engineer", company: "Acme", place: "New York", remote: "Hybrid" });
  assert.equal(worthChecking("data engineer"), false);
  assert.equal(worthChecking("founding designer nyc"), true);
});

test("the deploy gives the Worker its settings without printing them", async () => {
  const { workerSettings } = await import("../scripts/deploy/worker-settings.mjs");
  assert.deepEqual(workerSettings({}), { LLM_API_KEY: "off", PAID_STEPS_OFF: "none", PAID_MONTHLY_CAP_USD: "10", LLM_MONTHLY_BUDGET_USD: "8" });
  assert.equal(workerSettings({ PAID_MONTHLY_CAP_USD: "0" }).PAID_MONTHLY_CAP_USD, "0");
  const script = await readFile("scripts/deploy/worker-settings.mjs", "utf8");
  assert.doesNotMatch(script, /console\.log\([^\n]*(?:env\.|\$\{settings\.LLM_API_KEY\}|\$\{key\})/);
  assert.match(await readFile(".github/workflows/deploy-cloudflare.yml", "utf8"), /wrangler deploy --secrets-file/);
});
