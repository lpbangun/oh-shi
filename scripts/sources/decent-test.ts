/**
 * Measures lib/decent-company.ts on companies whose answer is known
 * (data/board-index/decent-test.csv, read by hand on 30 Dec 2026). The questions were
 * tuned on the set "tuned"; the set "unseen" was labelled before its first run.
 * It changes nothing on the site.
 *   (no flag)  free rules only, no paid call
 *   --paid     also asks the decision model about the unclear ones, max $0.02
 */
import { readFile } from "node:fs/promises";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import type { AtsProvider } from "../../lib/source-registry";
import { DECENT_STEP, openDecentJudge } from "./decent-judge";

const env = process.argv.includes("--paid") ? process.env : { ...process.env, PAID_STEPS_OFF: DECENT_STEP };
const judge = await openDecentJudge({ maxUsd: 0.0195, env });
const cases = (await readFile("data/board-index/decent-test.csv", "utf8")).trim().split("\n").slice(1).map((line) => line.split(","));
const count = new Map<string, number>();
try {
  for (const [board, website, known, set] of cases) {
    const at = board.indexOf(":");
    const texts = await fetchCanonicalBoard(board.slice(0, at) as AtsProvider, board.slice(at + 1), fetch, 30_000)
      .then(({ jobs }) => jobs.map((job) => job.description), () => [] as string[]);
    const { answer, by, siteRead, answers } = await judge.judge(website.split(".")[0], website, texts);
    const key = `${set}, known ${known}, ${by} says ${answer}`;
    count.set(key, (count.get(key) || 0) + 1);
    console.log(`DECENT ${known === answer ? "right" : answer === "unclear" ? "waits" : "WRONG"} ${board} known=${known} ${by}=${answer} jobs=${texts.length} site=${Number(siteRead)} ${answers ? JSON.stringify(answers) : ""}`);
  }
} finally {
  await judge.save();
  console.log(`${[...count].sort().map(([key, value]) => `${key}: ${value}`).join("\n")}\nCost $${judge.spent().toFixed(4)}`);
}
