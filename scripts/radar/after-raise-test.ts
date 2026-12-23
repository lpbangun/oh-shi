/**
 * One paid test: can the cheap model name the 3 most probable jobs after a raise?
 * Input: 90 companies without names, with only the facts from before the raise.
 * One call for each company, no retry. It stops before the run limit (MAX_USD).
 * The answers go to the log, and the scoring is done outside this script.
 */
import { readFileSync } from "node:fs";
import { completeJson, llmConfigFromEnv, memoryLlmCache } from "../../lib/radar/llm";
import { NEXT_ROLES } from "../../lib/radar/next-roles";
import { openRunLedger } from "./ledger";

const MAX_USD = 0.249; // $0.25 approved, and the stopped first run used $0.0006
/** More than the largest possible cost of one call: 5,600 output tokens at list price. */
const CALL_RESERVE_USD = 0.007;
const PARALLEL = 6;

type Answer = { top: Record<string, number>; why: string };
const roles = [...NEXT_ROLES];

const system = `You forecast hiring at a startup that just announced a raise. Every fact you get is from before or on the day of the raise.
Question: if the company posts at least one new job in the 30 days after the raise, what is the probability that at least one new job is for each role?
Roles (exact strings): ${roles.map((role) => `"${role}"`).join(", ")}.
Start with the outside view: most such companies post only a few new jobs, and software engineer is usually the most common role. Then use the inside view: the round and amount, what the company sells and to whom, and whom it already hires. Roles posted recently often repeat. Old jobs that are still open are weaker.
Think briefly. Reply: {"top": {role: probability between 0 and 1, for your 6 most probable roles}, "why": "one plain sentence for the first role, at most 25 words"}`;

function validate(value: unknown): Answer | null {
  const answer = value as Partial<Answer> | null;
  if (!answer || typeof answer.top !== "object" || !answer.top) return null;
  const top = Object.fromEntries(Object.entries(answer.top)
    .filter(([role, p]) => roles.includes(role) && typeof p === "number" && p >= 0 && p <= 1));
  return Object.keys(top).length >= 3 ? { top, why: String(answer.why || "") } : null;
}

async function main() {
  const facts = JSON.parse(readFileSync("evals/fixtures/after-raise-facts.json", "utf8")) as Array<{ id: string }>;
  const config = llmConfigFromEnv(process.env);
  if (!config) throw new Error("no LLM key, or the llm step is off");
  const ledger = await openRunLedger({ runKey: `after-raise-test:${process.env.GITHUB_RUN_ID || "local"}`, env: process.env });
  const cache = memoryLlmCache();
  let spent = 0, valid = 0, calls = 0, tokens = 0;
  const failures: Record<string, number> = {};
  const ask = async (fact: { id: string }) => {
    calls++;
    const result = await completeJson<Answer>({ task: "after-raise-test", system, user: JSON.stringify(fact), maxTokens: 600, validate }, {
      config, cache, ledger,
      onUsage: (usage) => { spent += usage.costUsd; tokens += usage.completionTokens; },
      onError: (reason) => { failures[reason.slice(0, 60)] = (failures[reason.slice(0, 60)] || 0) + 1; },
    });
    if (result.value) valid++;
    else failures[result.reason || "unknown"] = (failures[result.reason || "unknown"] || 0) + 1;
    console.log(`RESULT ${JSON.stringify({ id: fact.id, ...(result.value || { failed: result.reason }) })}`);
  };
  try {
    for (let at = 0; at < facts.length; at += PARALLEL) {
      if (spent + PARALLEL * CALL_RESERVE_USD > MAX_USD) { console.log(`stopped at the run limit after ${calls} calls`); break; }
      await Promise.all(facts.slice(at, at + PARALLEL).map(ask));
      if (at === 0 && valid < 5) { console.log("stopped: the first 6 calls did not work"); break; }
    }
  } finally {
    await ledger.save();
    console.log(`SUMMARY ${JSON.stringify({ model: config.models.fast, effort: config.reasoningEffort, calls, valid, tokens, usd: Number(spent.toFixed(5)), failures })}`);
  }
}

main().catch((error) => { console.error((error as Error).message); process.exitCode = 1; });
