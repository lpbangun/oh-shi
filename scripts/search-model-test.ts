/**
 * The one-time test of a small model in the search, approved by the owner on
 * 2026-12-26 for at most $0.06 (lib/search-model.ts holds that limit).
 *
 *   OH_SHI_BASE_URL=... OH_SHI_INGEST_TOKEN=... pnpm tsx scripts/search-model-test.ts
 *
 * It prints what each method shows, for a judge who does not know the method.
 */
import { readFile } from "node:fs/promises";
import { USD_PER_NEURON } from "../lib/search-model";
import { paidStepsOff } from "../lib/radar/spend";
import { openRunLedger } from "./radar/ledger";

type Pick = { effort: string; neurons: number; ms: number; tokensIn: number; tokensOut: number; stopped?: string; jobs: string[] | null };
type Result = { sentence: string; read: Omit<Pick, "effort" | "jobs"> & { json: unknown }; searchMs: number; picks: Pick[]; rules: string[]; candidates: Array<{ id: string; line: string }> };

const MAX_USD = 0.06;
/** Low reasoning costs more, so it runs on every second sentence of the first 24. */
const LOW_SENTENCES = 24;
/** Workers AI allows 20 requests a minute, and one sentence makes at most 3. */
const PAUSE_MS = 10_000;

async function main() {
  const env = process.env;
  const off = paidStepsOff(env);
  if (off.has("llm") || off.has("search-model-test")) { console.log("PAID_STEPS_OFF stops this test."); return; }
  const base = (env.OH_SHI_BASE_URL || "").replace(/\/+$/, "");
  const sentences = JSON.parse(await readFile("evals/fixtures/search-model-sentences.json", "utf8")) as Array<[string, string]>;
  const ledger = await openRunLedger({ runKey: `search-model-test:${env.GITHUB_RUN_ID || Date.now()}`, env, saveEvery: 10 });
  const llmCap = Number(env.LLM_MONTHLY_BUDGET_USD || 3);
  let spent = 0;
  try {
    for (const [index, [id, sentence]] of sentences.entries()) {
      if (!(await ledger.spentTotal() + 0.01 <= ledger.totalCapUsd) || !(await ledger.spentThisMonth("llm") + 0.01 <= llmCap) || spent >= MAX_USD) { console.log("Stopped: a spend limit is reached."); break; }
      const response = await fetch(`${base}/api/internal/search-model-test`, {
        method: "POST", headers: { Authorization: `Bearer ${env.OH_SHI_INGEST_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ sentence, low: index < LOW_SENTENCES && index % 2 === 0 }), signal: AbortSignal.timeout(180_000),
      });
      if (!response.ok) { console.log(`Stopped: HTTP ${response.status} for ${id}.`); process.exitCode = 1; break; }
      const result = await response.json() as Result;
      const calls = [result.read, ...result.picks];
      // Free neurons are counted at their price too, so the ledger never shows too little.
      const usd = calls.reduce((sum, call) => sum + call.neurons, 0) * USD_PER_NEURON;
      spent += usd;
      await ledger.record({ kind: "llm", provider: "workers-ai/deepseek-v4.1-flash-1017", usd, units: calls.length, note: "search-model-test" });
      console.log(`RESULT ${JSON.stringify({ id, ...result })}`);
      const stopped = calls.find((call) => call.stopped);
      if (stopped) console.log(`${id}: ${stopped.stopped}`);
      if (calls.some((call) => /limit|free neurons|failed/.test(call.stopped || ""))) { process.exitCode = 1; break; }
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
  } finally {
    await ledger.save();
    console.log(`Cost at full price: $${spent.toFixed(4)}`);
  }
}

await main();
