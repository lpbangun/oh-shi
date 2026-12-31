/**
 * One paid test (hard stop $0.25): can DeepSeek with more thinking name the next types of role after a raise?
 * Six other companies set the price and the thinking level. Then one call for each of the 90 cases, and one repeat for a failed call.
 * The answers go to the log without company names. The scoring is done outside this script.
 */
import { readFileSync } from "node:fs";
import { completeJson, llmConfigFromEnv, memoryLlmCache, type ReasoningEffort } from "../../lib/radar/llm";
import { openRunLedger } from "./ledger";

const MAX_USD = 0.25;
const PROJECTION_LIMIT_USD = 0.2;
const TYPES = ["Engineering", "AI and data", "Hardware", "Product and design", "Sales", "Customer", "Marketing", "Operations", "Finance and legal", "People"];
const ANSWER_TOKENS = 600;
const PARALLEL = 10;

type Fact = { id: string };
type Answer = { p: Record<string, number>; why: string };

const system = `You are a careful forecaster of startup hiring. A startup just announced a raise. All facts are from before the announcement.
Question for each type of role: what is the probability that the company posts at least one new job of this type in the 30 days after the raise? Assume that it posts at least one new job of some type.
Types: Engineering (software, security, engineering managers); AI and data (ML, research, data, analytics); Hardware (hardware, robotics, manufacturing, lab production); Product and design; Sales (account executives, SDR, sales leaders, partnerships); Customer (forward-deployed, solutions, customer success, support); Marketing (growth, content, brand); Operations (operations, chief of staff, office, assistants); Finance and legal; People (recruiting, HR).
Work in this order:
1. Outside view: start from base_rates_percent, which are the rates of similar raised startups.
2. Recent hiring: percent_posted_again_by_number_of_jobs_in_90_days shows how often a type came again after 0, 1, 2-3 or 4+ recent jobs of that type. Older open jobs are a weak sign.
3. Inside view: what does this company build and sell, to whom, and what must it do next with this amount of money at this round? Which people does that need first? Change the numbers only for a clear reason from the facts.
4. Check that the 3 highest types are the ones you would bet on.
Reply: {"p": {type: probability from 0 to 1, for all 10 types}, "why": "the main reason for the first type, at most 20 words"}`;

function validate(value: unknown): Answer | null {
  const answer = value as Partial<Answer> | null;
  if (!answer || typeof answer.p !== "object" || !answer.p) return null;
  const p = Object.fromEntries(Object.entries(answer.p).filter(([type, x]) => TYPES.includes(type) && typeof x === "number" && x >= 0 && x <= 1));
  return Object.keys(p).length >= 8 ? { p, why: String(answer.why || "") } : null;
}

async function main() {
  const read = (name: string) => JSON.parse(readFileSync(`evals/fixtures/${name}.json`, "utf8")) as Fact[];
  const cases = read("after-raise-facts-2"), pilot = read("after-raise-pilot-2");
  const base = llmConfigFromEnv(process.env);
  if (!base) throw new Error("no LLM key, or the llm step is off");
  // Only DeepSeek is tested, so no backup model may answer.
  const config = { ...base, backups: [], sameEffort: true };
  // The largest possible cost of one call at list price.
  const reserve = ((config.reasoningTokenBudget + ANSWER_TOKENS) * 1.2 + 3000 * 0.3) / 1_000_000;
  const ledger = await openRunLedger({ runKey: `after-raise-test-2:${process.env.GITHUB_RUN_ID || "local"}`, env: process.env });
  let spent = 0, tokens = 0, calls = 0, lost = 0;
  const failures: Record<string, number> = {}, hosts: Record<string, number> = {};
  const ask = async (fact: Fact, effort: ReasoningEffort, label: string) => {
    calls++;
    const result = await completeJson<Answer>({ task: "after-raise-test-2", system, user: JSON.stringify(fact), maxTokens: ANSWER_TOKENS, validate }, {
      config: { ...config, reasoningEffort: effort }, cache: memoryLlmCache(), ledger,
      onUsage: (usage) => { spent += usage.costUsd; tokens += usage.completionTokens; hosts[usage.provider || "?"] = (hosts[usage.provider || "?"] || 0) + 1; },
      onError: (reason) => {
        failures[reason.slice(0, 60)] = (failures[reason.slice(0, 60)] || 0) + 1;
        // A call that we stopped can still be billed, and nobody tells us the price.
        if (reason.startsWith("network")) { lost++; spent += 0.005; }
      },
    });
    console.log(`${label} ${JSON.stringify({ id: fact.id, ...(result.value || { failed: result.reason }) })}`);
    return Boolean(result.value);
  };
  const askAll = async (facts: Fact[], effort: ReasoningEffort, label: string) => {
    const failed: Fact[] = [];
    let next = 0, open = 0, stopped = false;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < facts.length && !stopped) {
        // Every open call can cost the full reserve, so the total can never pass the limit.
        if (spent + (open + 1) * reserve > MAX_USD) {
          if (open === 0) { stopped = true; break; }
          await new Promise((done) => setTimeout(done, 1000));
          continue;
        }
        const fact = facts[next++]; open++;
        try { if (!await ask(fact, effort, label)) failed.push(fact); } finally { open--; }
      }
    }));
    if (stopped) console.log(`stopped at the limit, ${facts.length - next} not asked`);
    return failed;
  };
  let effort: ReasoningEffort = "medium";
  try {
    for (const level of ["max", "high", "medium"] as const) {
      effort = level;
      const before = spent;
      const failed = await askAll(pilot, level, "PILOT");
      const projected = (spent - before) / pilot.length * cases.length;
      console.log(`PRICE ${JSON.stringify({ level, failed: failed.length, projected: Number(projected.toFixed(4)), spent: Number(spent.toFixed(5)) })}`);
      if (failed.length > 2 && level === "medium") throw new Error("the price check did not work");
      if (failed.length <= 1 && projected <= Math.min(PROJECTION_LIMIT_USD, MAX_USD - spent - 2 * reserve)) break;
    }
    const failed = await askAll(cases, effort, "RESULT");
    if (failed.length) await askAll(failed, effort, "RESULT");
  } finally {
    await ledger.save();
    console.log(`SUMMARY ${JSON.stringify({ model: config.models.fast, effort, calls, lost, tokens, usd: Number(spent.toFixed(5)), failures, hosts })}`);
  }
}

main().catch((error) => { console.error((error as Error).message); process.exitCode = 1; });
