/** ONE-TIME TEST, not for merge: Gemini Decision 2 on the jobs that the live site finds. Approved 2026-12-26; stops at $0.048. */
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { llmConfigFromEnv } from "../../lib/radar/llm";
import { openRunLedger } from "../radar/ledger";

const MAX_USD = 0.048;
const MODEL = "google/gemini-decision-2";
const ASK = "meet every wish in the person's sentence? True only if the kind of work, the place, the level for this person, the kind of company and the type of contract fit, for each of these that the sentence asks for. False if the job breaks one of the wishes.";

type Search = { id: string; q: string; jobs: Array<{ id: string; facts: unknown }> };
type Reply = { answers?: Record<string, { noul?: number }>; usage?: { cost?: number; input_tokens?: number } };

async function main() {
  const config = llmConfigFromEnv(process.env);
  if (!config?.baseUrl.includes("openrouter.ai")) throw new Error("No OpenRouter key, or llm is off");
  const data = JSON.parse(await readFile("scripts/decision-test/live.json", "utf8")) as Search[];
  const ledger = await openRunLedger({ runKey: `decision-live:${process.env.GITHUB_RUN_ID}`, env: process.env, saveEvery: 500 });
  const out: Record<string, unknown> = {};
  let spent = 0;
  const ask = async (key: string, state: unknown, questions: Record<string, unknown>) => {
    if (spent > MAX_USD - 0.003 || await ledger.spentThisMonth("llm") >= config.monthlyBudgetUsd || await ledger.spentTotal() >= ledger.totalCapUsd) {
      out[key] = "limit";
      return;
    }
    const start = Date.now();
    const response = await fetch(`${config.baseUrl}/decisions`, {
      method: "POST", headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODEL, state, questions }), signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    const body = await response?.json().catch(() => null) as Reply | null;
    const usd = body?.usage?.cost ?? 0;
    spent += usd;
    if (usd) await ledger.record({ kind: "llm", provider: MODEL, usd, units: 1, note: "decision-test" });
    out[key] = body?.answers
      ? { a: Object.fromEntries(Object.entries(body.answers).map(([name, answer]) => [name, answer.noul])), ms: Date.now() - start, usd, t: body.usage?.input_tokens }
      : { error: response?.status || "network", text: JSON.stringify(body).slice(0, 200) };
  };
  try {
    // One call for the whole list, then one call per job: does the cheap way give the same answers?
    for (const search of data) {
      if (!search.jobs.length) continue;
      await ask(`list:${search.id}`,
        { person_wants: search.q, jobs: Object.fromEntries(search.jobs.map((job, at) => [`job_${at + 1}`, job.facts])) },
        Object.fromEntries(search.jobs.map((_, at) => [`job_${at + 1}`, { type: "noul", instructions: `Does job_${at + 1} ${ASK}` }])));
    }
    const singles = data.flatMap((search) => search.jobs.map((job, at) => ({ key: `one:${search.id}:${at + 1}`, state: { person_wants: search.q, job: job.facts } })));
    let next = 0;
    await Promise.all(Array.from({ length: 10 }, async () => {
      while (next < singles.length) {
        const { key, state } = singles[next++];
        await ask(key, state, { a: { type: "noul", instructions: `Does this job ${ASK}` } });
      }
    }));
  } finally {
    await ledger.save();
    console.log(`TOTAL $${spent.toFixed(4)}`);
    console.log((gzipSync(JSON.stringify(out)).toString("base64").match(/.{1,4000}/g) || []).map((line) => `DATA:${line}`).join("\n"));
  }
}

await main();
