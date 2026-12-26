/**
 * ONE-TIME TEST, not for merge. Two decision models from OpenRouter answer
 * questions about saved public data. Approved by the owner on 2026-12-26:
 * the two best models on the Artificial Analysis index that OpenRouter has,
 * at most $0.25 for everything. Writes only to the spend ledger.
 */
import { readFile, writeFile } from "node:fs/promises";
import { llmConfigFromEnv } from "../../lib/radar/llm";
import { openRunLedger } from "../radar/ledger";

const MAX_USD = 0.25;
const PARALLEL = 12;
/** Best first (Artificial Analysis Decision Index v2.1, read 2026-12-26). The first two that OpenRouter lists are tested. */
const RANKED = [/^nace-ai\/drex-max-v2\.5$/, /^salesforce\/koa/, /^fastino\/glide.*1\.3$/, /^google\/gemini-decision-2$/, /^nace-ai\/drex-max-v2$/];

type Question = { type: "noul" | "choice"; instructions: string; criteria?: Record<string, string> };
type Item = { key: string; state: unknown; question: Question };
type Data = {
  search: Array<{ id: string; q: string; jobs: Array<[string, string, string]> }>;
  companies: Array<{ id: string; name: string; domain: string; titles: string[]; text: string }>;
  boards: Array<{ id: string; company: string; domain: string; board: string; titles: string[]; text: string }>;
};

const SEARCH: Question = { type: "noul", instructions: "Does this job meet every wish in the person's sentence? True only if the kind of work, the place, the level for this person, the kind of company and the type of contract fit, for each of these that the sentence asks for. False if the job breaks one of the wishes." };
const POST: Question = { type: "choice", instructions: "What does the author of this X post announce?", criteria: {
  hiring: "The author's own company (a startup or tech company) is hiring now. Not recruiters, staffing agencies, job boards, investors, people who post jobs of other companies, or people who look for work.",
  raise: "The author's company announces its own new equity funding round. Not a valuation, revenue, or a new fund.",
  other: "Anything else.",
} };
const HEADLINE: Question = { type: "noul", instructions: "Does this headline announce a private startup's own equity funding round? False for a venture fund that raises money, a public company, an acquisition, debt, or a list of several deals." };
const FIELD: Question = { type: "choice", instructions: "In which field is this company's own product? Use only the facts given. Choose not_clear if they do not say what the company makes.", criteria: {
  H: "Healthcare: care, clinics, patients, health software", B: "Biotechnology and life sciences", A: "Artificial intelligence as the product itself: models or AI infrastructure", D: "Developer tools and cloud infrastructure",
  S: "Enterprise software for business teams: sales, marketing, support, operations", N: "Science and research", C: "Consumer product or app", F: "Financial technology, payments, lending, insurance, accounting", E: "Climate and energy",
  Y: "Cybersecurity", L: "Logistics, transport and mobility", M: "Media, games and entertainment", R: "Hardware, robotics, space and chips", G: "Government and defense", P: "Real estate", J: "Human resources and recruiting", T: "Legal technology", K: "Education technology", W: "Food and commerce", U: "not_clear: the facts do not say what the company makes", O: "Another field",
} };
const BOARD: Question = { type: "noul", instructions: "Do these job postings belong to the named company itself, and not to another company?" };

async function main() {
  const env = process.env;
  const config = llmConfigFromEnv(env);
  if (!config?.baseUrl.includes("openrouter.ai")) throw new Error("No OpenRouter key, or llm is switched off");
  const headers = { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" };
  const listed = (await (await fetch(`${config.baseUrl}/models?output_modalities=decisions`, { headers })).json() as { data: Array<{ id: string; pricing?: { prompt?: string } }> }).data;
  console.log(`LISTED ${listed.map((model) => `${model.id}=$${(Number(model.pricing?.prompt || 0) * 1e6).toFixed(3)}`).join(" ")}`);
  const models = RANKED.flatMap((pattern) => listed.find((model) => pattern.test(model.id))?.id ?? []).slice(0, 2);
  console.log(`TESTING ${models.join(" ")}`);
  if (models.length < 2 || env.LIST_ONLY === "1") return;

  const data = JSON.parse(await readFile("scripts/decision-test/data.json", "utf8")) as Data;
  const bench = JSON.parse(await readFile("evals/fixtures/llm-bench.json", "utf8")) as { posts: Array<{ id: string; text: string }>; headlines: Array<{ id: string; title: string }> };
  const items: Item[] = [
    ...bench.posts.map((post) => ({ key: `post:${post.id}`, state: { post: post.text }, question: POST })),
    ...bench.headlines.map((item) => ({ key: `news:${item.id}`, state: { headline: item.title }, question: HEADLINE })),
    ...data.companies.map(({ id, ...facts }) => ({ key: `field:${id}`, state: facts, question: FIELD })),
    ...data.boards.map(({ id, ...facts }) => ({ key: `board:${id}`, state: facts, question: BOARD })),
    ...data.search.flatMap((search) => search.jobs.map(([id, line, about]) => ({ key: `search:${search.id}:${id}`, state: { person_wants: search.q, job: `(title | company | place | remote | type | pay) ${line}`, posting_starts: about }, question: SEARCH }))),
  ];
  const ledger = await openRunLedger({ runKey: `decision-test:${env.GITHUB_RUN_ID || Date.now()}`, env, saveEvery: 500 });
  let spent = 0;
  let stopped = "";
  const out: Record<string, Record<string, unknown>> = {};
  try {
    // Both models take the same item one after the other, so a stop leaves them equal.
    for (const model of models) out[model] = {};
    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < items.length && !stopped) {
        const item = items[next++];
        for (const model of models) {
          if (spent >= MAX_USD - 0.01 || await ledger.spentThisMonth("llm") >= config.monthlyBudgetUsd || await ledger.spentTotal() >= ledger.totalCapUsd) { stopped = "a spend limit is reached"; break; }
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const start = Date.now();
            try {
              const response = await fetch(`${config.baseUrl}/decisions`, { method: "POST", headers, body: JSON.stringify({ model, state: item.state, questions: { a: item.question } }), signal: AbortSignal.timeout(30_000) });
              const body = await response.json() as { answers?: { a?: { type: string; noul?: number; choice?: string; confidence?: number; probabilities?: Record<string, number> } }; usage?: { input_tokens?: number; cost?: number }; error?: { message?: string } };
              const answer = body.answers?.a;
              if (!response.ok || !answer) { out[model][item.key] = { error: `${response.status} ${body.error?.message || answer?.type || ""}`.slice(0, 160) }; if (response.status === 429 || response.status >= 500) { await new Promise((done) => setTimeout(done, 2_000 * (attempt + 1))); continue; } break; }
              const usd = body.usage?.cost ?? (body.usage?.input_tokens || 1_000) * 1e-7;
              spent += usd;
              await ledger.record({ kind: "llm", provider: model, usd, units: 1, note: "decision-test" });
              out[model][item.key] = { v: answer.noul ?? answer.choice, c: answer.confidence, p: answer.choice ? answer.probabilities?.[answer.choice] : undefined, ms: Date.now() - start, usd, t: body.usage?.input_tokens };
              break;
            } catch (error) { out[model][item.key] = { error: String((error as Error).message).slice(0, 120) }; }
          }
        }
      }
    }));
  } finally {
    await ledger.save();
    await writeFile("decision-test-result.json", JSON.stringify(out));
    for (const model of models) {
      const rows = Object.values(out[model]) as Array<{ usd?: number; error?: string }>;
      console.log(`${model}: ${rows.length} of ${items.length} answered or failed, ${rows.filter((row) => row.error).length} errors, $${rows.reduce((sum, row) => sum + (row.usd || 0), 0).toFixed(4)}; first errors: ${[...new Set(rows.flatMap((row) => row.error || []))].slice(0, 3).join(" ; ")}`);
    }
    console.log(`TOTAL $${spent.toFixed(4)} ${stopped}`);
  }
}

await main();
