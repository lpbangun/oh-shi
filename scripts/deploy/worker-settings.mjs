#!/usr/bin/env node
/**
 * Writes the file for `wrangler deploy --secrets-file`: the AI key and the spend
 * limits, for the paid search check in the Worker. It never prints a value.
 * Each deploy sends every name, because Cloudflare keeps a name that is left
 * out: a switch that was removed on GitHub would stay on in the Worker.
 * So a new value of a GitHub variable reaches the Worker with the next deploy.
 *
 * Usage: node scripts/deploy/worker-settings.mjs <file>
 */
import { writeFileSync } from "node:fs";

/** "off" is not a real key, step or limit: it means "not set", because an empty value is not kept. */
export function workerSettings(env) {
  const key = (env.LLM_API_KEY || "").trim();
  return {
    // Only an OpenRouter key can use the approved model.
    LLM_API_KEY: key.startsWith("sk-or-") ? key : "off",
    PAID_STEPS_OFF: (env.PAID_STEPS_OFF || "").trim() || "none",
    // The same defaults as lib/radar/spend.ts and lib/radar/llm.ts.
    PAID_MONTHLY_CAP_USD: (env.PAID_MONTHLY_CAP_USD || "").trim() || "10",
    LLM_MONTHLY_BUDGET_USD: (env.LLM_MONTHLY_BUDGET_USD || "").trim() || "8",
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) { console.error("Name the file to write."); process.exit(1); }
  const settings = workerSettings(process.env);
  writeFileSync(file, JSON.stringify(settings), { mode: 0o600 });
  console.log(`Worker settings: AI key ${settings.LLM_API_KEY === "off" ? "NOT set, so the search check is off" : "set"}.`);
}
