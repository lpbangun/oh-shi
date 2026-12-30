/** ONE-TIME TEST, not for merge: old and new wording of the site search question. Approved 2026-12-30; stops at $0.08. */
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { llmConfigFromEnv } from "../../lib/radar/llm";
import { openRunLedger } from "../radar/ledger";

const MAX_USD = 0.08;
/** The dearest single call: 8,000 tokens at $0.10 a million, with room. */
const CALL_USD = 0.003;
const GEMINI = "google/gemini-decision-2";

const oldWording = (job: string) => ({
  type: "noul",
  instructions: `Does ${job} meet every wish in the person's sentence? True only if the kind of work, the place, the level for this person, the kind of company and the type of contract fit, for each of these that the sentence asks for. False if the job breaks one of the wishes.`,
});
const newWording = (job: string) => ({
  type: "noul",
  instructions: `Does \`jobs.${job}\` belong in the search results for \`person_wants\`? Judge only what the sentence asks for: the kind of work, the place, the level, the kind of company, the type of contract. What the person did before is background, not a wish. A fact that the job does not state is unknown, and unknown does not count against the job.`,
  criteria: {
    true_description: "The work is the kind that the person asks for, or a realistic next job for someone with their background, and no stated fact of the job goes against a wish.",
    false_description: "It is another kind of work, or a stated fact goes against a wish: a place outside the area, far more years or a much higher level than this person has, another kind of company, or another type of contract.",
  },
});

type Search = { id: string; q: string; jobs: Array<{ id: string; facts: unknown }> };
type Reply = { answers?: Record<string, { noul?: number }>; usage?: { cost?: number; input_tokens?: number } };
type Listed = { id: string; pricing?: { prompt?: string } };

async function main() {
  const config = llmConfigFromEnv(process.env);
  if (!config?.baseUrl.includes("openrouter.ai")) throw new Error("No OpenRouter key, or llm is off");
  const headers = { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" };
  const paths = ["/models", "/models?output_modalities=decision", "/models?output_modalities=all"];
  const listed: Listed[] = [];
  for (const path of paths) {
    const response = await fetch(`${config.baseUrl}${path}`, { headers }).catch(() => null);
    const body = await response?.json().catch(() => null) as { data?: Listed[] } | null;
    listed.push(...(body?.data || []));
  }
  const snaps = listed.filter(({ id }) => /subq|snap/i.test(id));
  console.log("SNAP", JSON.stringify(snaps.map(({ id, pricing }) => [id, pricing?.prompt])));
  const snap = snaps.find(({ id, pricing }) => /snap.*1\.3/i.test(id) && Number(pricing?.prompt) <= 0.0000001)?.id;

  const data = JSON.parse(await readFile("scripts/decision-test/live.json", "utf8")) as Search[];
  const ledger = await openRunLedger({ runKey: `decision-live:${process.env.GITHUB_RUN_ID}`, env: process.env, saveEvery: 500 });
  const out: Record<string, unknown> = {};
  let spent = 0;
  const ask = async (key: string, model: string, state: unknown, questions: Record<string, unknown>) => {
    if (spent > MAX_USD - CALL_USD || await ledger.spentThisMonth("llm") >= config.monthlyBudgetUsd || await ledger.spentTotal() >= ledger.totalCapUsd) {
      out[key] = "limit";
      return true;
    }
    const start = Date.now();
    const response = await fetch(`${config.baseUrl}/decisions`, {
      method: "POST", headers, body: JSON.stringify({ model, state, questions }), signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    const body = await response?.json().catch(() => null) as Reply | null;
    // With no stated cost, book the dearest call.
    const usd = body?.usage?.cost ?? (response && !response.ok ? 0 : CALL_USD);
    spent += usd;
    if (usd) await ledger.record({ kind: "llm", provider: model, usd, units: 1, note: "decision-test" });
    if (body?.answers) {
      const a = Object.fromEntries(Object.entries(body.answers).map(([name, answer]) => [name, answer.noul]));
      out[key] = { a, ms: Date.now() - start, usd, t: body.usage?.input_tokens };
      return true;
    }
    out[key] = { error: response?.status || "network", text: JSON.stringify(body).slice(0, 300) };
    console.log("FAILED", key, JSON.stringify(out[key]));
    return false;
  };
  const arms: Array<[string, string, typeof newWording | typeof oldWording]> = [["old", GEMINI, oldWording], ["new", GEMINI, newWording]];
  if (snap) arms.push(["snap", snap, newWording]);
  try {
    for (const [arm, model, wording] of arms) {
      for (const search of data) {
        if (!search.jobs.length) continue;
        const names = search.jobs.map((_, at) => `job_${at + 1}`);
        const state = { person_wants: search.q, jobs: Object.fromEntries(search.jobs.map((job, at) => [names[at], job.facts])) };
        const answered = await ask(`${arm}:${search.id}`, model, state, Object.fromEntries(names.map((name) => [name, wording(name)])));
        // A refused format or model: stop this arm.
        if (!answered && search === data[0]) break;
      }
    }
  } finally {
    await ledger.save();
    console.log(`TOTAL $${spent.toFixed(4)}`);
    console.log((gzipSync(JSON.stringify(out)).toString("base64").match(/.{1,4000}/g) || []).map((line) => `DATA:${line}`).join("\n"));
  }
}

await main();
