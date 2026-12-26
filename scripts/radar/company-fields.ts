/**
 * Picks a field for each company in "Other", once (lib/company-fields.ts).
 * Approved by the owner on 2026-12-26 for one pass: about $0.05 for 781 companies.
 * A company that was read is never read again, so a second run costs almost nothing.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN, LLM_API_KEY, the caps of AGENTS.md.
 * --dry-run prints the choices for the first 100 companies and writes only the cost.
 */
import { chosenSector, COMPANY_FIELDS_STEP, FIELD_QUESTION, type CompanyField, type CompanyToRead } from "../../lib/company-fields";
import { canDecide, decide, DECISION_MODEL, worstCaseUsd } from "../../lib/decision-model";
import { llmConfigFromEnv } from "../../lib/radar/llm";
import { paidStepsOff } from "../../lib/radar/spend";
import { openRunLedger } from "./ledger";

const MAX_USD = 0.08;
const PARALLEL = 8;
const dryRun = process.argv.includes("--dry-run");

const base = (process.env.OH_SHI_BASE_URL || "").trim().replace(/\/+$/, "");
async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: `Bearer ${process.env.OH_SHI_INGEST_TOKEN}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${path.split("?")[0]} -> HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

async function main() {
  const config = llmConfigFromEnv(process.env);
  if (!canDecide(config) || paidStepsOff(process.env).has(COMPANY_FIELDS_STEP)) {
    console.log("No OpenRouter key, or the step is switched off. Nothing to do.");
    return;
  }
  const runKey = `${COMPANY_FIELDS_STEP}:${process.env.GITHUB_RUN_ID || Date.now()}`;
  const ledger = await openRunLedger({ runKey, env: process.env, saveEvery: 200 });
  let spent = 0;
  let failed = 0;
  let stopped = "";
  const counts = new Map<string, number>();

  const readCompany = async ({ id, ...facts }: CompanyToRead): Promise<CompanyField | null> => {
    const worst = worstCaseUsd(facts, { field: FIELD_QUESTION });
    if (spent + worst * PARALLEL > MAX_USD || await ledger.spentThisMonth("llm") + worst > config.monthlyBudgetUsd || await ledger.spentTotal() + worst > ledger.totalCapUsd) {
      stopped = "a spend limit is reached";
      return null;
    }
    const { answers, usd } = await decide(config, facts, { field: FIELD_QUESTION });
    spent += usd ?? worst;
    await ledger.record({ kind: "llm", provider: DECISION_MODEL.id, usd: usd ?? worst, units: 1, note: COMPANY_FIELDS_STEP });
    const answer = answers?.field;
    // No answer is "unknown": the company stays on the list for a later run.
    if (!answer?.choice) { failed += 1; return null; }
    const sector = chosenSector(answer.choice, answer.probability);
    counts.set(sector || "not clear", (counts.get(sector || "not clear") || 0) + 1);
    if (dryRun) console.log(`${facts.name} (${facts.domain}): ${sector || "not clear"}`);
    return { companyId: id, sector, probability: answer.probability ?? null, model: DECISION_MODEL.id, decidedAt: new Date().toISOString() };
  };

  try {
    while (!stopped) {
      const { rows } = await api<{ rows: CompanyToRead[] }>("/api/internal/radar/context?part=company-fields&limit=100");
      const fields: CompanyField[] = [];
      let next = 0;
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (next < rows.length && !stopped) {
          const field = await readCompany(rows[next++]);
          if (field) fields.push(field);
        }
      }));
      if (dryRun || !fields.length) break;
      await api("/api/internal/radar/import", { kind: "company_fields", run_key: runKey, records: fields });
      if (rows.length < 100) break;
    }
  } finally {
    await ledger.save();
    console.log(`${[...counts.values()].reduce((sum, count) => sum + count, 0)} companies read, ${failed} without an answer, $${spent.toFixed(4)}. ${stopped}`);
    console.log([...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name}: ${count}`).join("\n"));
  }
  if (failed && !counts.size) process.exitCode = 1;
}

await main();
