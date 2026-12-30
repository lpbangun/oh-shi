/**
 * Measures lib/decent-company.ts on companies whose answer is known
 * (data/board-index/decent-test.csv, read by hand on 30 Dec 2026). The questions were
 * tuned on the set "tuned"; the set "unseen" was labelled before its first run. It changes
 * nothing on the site.
 *   (no flag)  free rules only, no paid call
 *   --paid     also asks the decision model about the unclear ones, max $0.02
 */
import { readFile } from "node:fs/promises";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { decentByFacts, decentByModel, decentState, DECENT_QUESTIONS, jobFacts, siteFacts } from "../../lib/decent-company";
import { canDecide, decide, DECISION_MODEL, worstCaseUsd } from "../../lib/decision-model";
import { llmConfigFromEnv } from "../../lib/radar/llm";
import type { AtsProvider } from "../../lib/source-registry";
import { openRunLedger } from "../radar/ledger";

const STEP = "decent-company";
const MAX_USD = 0.0195;
const paid = process.argv.includes("--paid");
const config = paid ? llmConfigFromEnv(process.env) : null;
if (paid && !canDecide(config)) throw new Error("The decision model needs an OpenRouter key.");
const ledger = paid ? await openRunLedger({ runKey: `${STEP}:${process.env.GITHUB_RUN_ID || Date.now()}`, env: process.env, saveEvery: 200 }) : null;

const cases = (await readFile("data/board-index/decent-test.csv", "utf8")).trim().split("\n").slice(1).map((line) => line.split(","));
const count = new Map<string, number>();
let spent = 0;
try {
  for (const [board, website, known, set] of cases) {
    const at = board.indexOf(":");
    const texts = await fetchCanonicalBoard(board.slice(0, at) as AtsProvider, board.slice(at + 1), fetch, 30_000)
      .then(({ jobs }) => jobs.map((job) => job.description), () => [] as string[]);
    const html = await fetch(`https://${website}/`, { headers: { "User-Agent": "OH-SHI-discovery/1.0" }, signal: AbortSignal.timeout(15_000) })
      .then((response) => (response.ok ? response.text() : ""), () => "");
    const site = siteFacts(html.slice(0, 1_000_000));
    const jobs = jobFacts(texts);
    let answer = decentByFacts(jobs);
    let by = "facts";
    let detail = "";
    if (answer === "unclear" && ledger && canDecide(config)) {
      const state = decentState(website.split(".")[0], site, texts);
      const worst = worstCaseUsd(state, DECENT_QUESTIONS);
      if (spent + worst > MAX_USD || await ledger.spentThisMonth("llm") + worst > config.monthlyBudgetUsd || await ledger.spentTotal() + worst > ledger.totalCapUsd) {
        console.log("Stopped: a spend limit is reached.");
        break;
      }
      const { answers, usd } = await decide(config, state, DECENT_QUESTIONS);
      spent += usd ?? worst;
      await ledger.record({ kind: "llm", provider: DECISION_MODEL.id, usd: usd ?? worst, units: 1, note: STEP });
      answer = decentByModel(answers, jobs.raised);
      by = "model";
      detail = JSON.stringify(answers);
    }
    const key = `${set}, known ${known}, ${by} says ${answer}`;
    count.set(key, (count.get(key) || 0) + 1);
    console.log(`DECENT ${known === answer ? "right" : answer === "unclear" ? "waits" : "WRONG"} ${board} known=${known} ${by}=${answer} jobs=${jobs.jobs} real=${jobs.realRoles.toFixed(1)} pay=${jobs.showsPay.toFixed(1)} site=${Number(site.read)} raised=${Number(jobs.raised)} ${detail}`);
  }
} finally {
  await ledger?.save();
  console.log(`${[...count].sort().map(([key, value]) => `${key}: ${value}`).join("\n")}\nCost $${spent.toFixed(4)}`);
}
