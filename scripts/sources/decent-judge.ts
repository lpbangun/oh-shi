/**
 * Asks the decision model if a company is decent (lib/decent-company.ts).
 * Logani approved it on 30 Dec 2026 for new companies without a known raise, at
 * most $0.50 a month: that is $0.016 a day. A spend limit, a switched-off step
 * or no answer gives "unclear", never "no".
 */
import { decentByFacts, decentByModel, decentState, DECENT_QUESTIONS, jobFacts, siteFacts, type Decent } from "../../lib/decent-company";
import { canDecide, decide, DECISION_MODEL, worstCaseUsd, type Decision } from "../../lib/decision-model";
import { llmConfigFromEnv } from "../../lib/radar/llm";
import { paidStepsOff } from "../../lib/radar/spend";
import { openRunLedger } from "../radar/ledger";

export const DECENT_STEP = "decent-company";
export const DECENT_USD_PER_DAY = 0.016;

export type Judged = { answer: Decent; by: "facts" | "model" | "limit"; siteRead: boolean; pitch: string; answers: Record<string, Decision> | null };

export async function openDecentJudge({ maxUsd, env = process.env }: { maxUsd: number; env?: Record<string, string | undefined> }) {
  const config = paidStepsOff(env).has(DECENT_STEP) ? null : llmConfigFromEnv(env);
  const ledger = canDecide(config) ? await openRunLedger({ runKey: `${DECENT_STEP}:${env.GITHUB_RUN_ID || Date.now()}`, env, saveEvery: 50 }) : null;
  let spent = 0;
  return {
    spent: () => spent,
    save: async () => { await ledger?.save(); },
    async judge(name: string, domain: string, texts: string[]): Promise<Judged> {
      const jobs = jobFacts(texts);
      const free = decentByFacts(jobs);
      if (free !== "unclear") return { answer: free, by: "facts", siteRead: false, pitch: "", answers: null };
      const html = await fetch(`https://${domain}/`, { headers: { "User-Agent": "OH-SHI-discovery/1.0" }, signal: AbortSignal.timeout(15_000) })
        .then((response) => (response.ok ? response.text() : ""), () => "");
      const site = siteFacts(html.slice(0, 1_000_000));
      const out = { siteRead: site.read, pitch: site.text.slice(0, 200) };
      const state = decentState(name, site, texts);
      const worst = worstCaseUsd(state, DECENT_QUESTIONS);
      if (!ledger || !canDecide(config) || spent + worst > maxUsd || await ledger.spentThisMonth("llm") + worst > config.monthlyBudgetUsd
        || await ledger.spentTotal() + worst > ledger.totalCapUsd) return { ...out, answer: "unclear", by: "limit", answers: null };
      const { answers, usd } = await decide(config, state, DECENT_QUESTIONS);
      spent += usd ?? worst;
      await ledger.record({ kind: "llm", provider: DECISION_MODEL.id, usd: usd ?? worst, units: 1, note: DECENT_STEP });
      return { ...out, answer: decentByModel(answers, jobs.raised), by: "model", answers };
    },
  };
}
