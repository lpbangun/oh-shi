/**
 * Side-by-side of cheap OpenRouter models on the radar's real labeling tasks,
 * scored against hand labels in evals/fixtures/llm-bench.json, and on the first
 * reading and the publish check of LinkedIn posts (evals/fixtures/linkedin-bench.json,
 * invented posts).
 *
 *   LLM_API_KEY=sk-or-... pnpm tsx scripts/radar/llm-bench.ts
 *
 * OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN are required: the bench counts against
 * the same monthly caps as the other paid jobs, and stops after BENCH_MAX_USD ($0.15) in one run.
 *
 * BENCH_MODELS (optional) overrides the candidate list: comma-separated
 * "label=regex@effort" entries; regex is matched against OpenRouter model ids.
 */
import { readFile } from "node:fs/promises";
import { llmConfigFromEnv, memoryLlmCache, type LlmConfig, type LlmDeps, type ReasoningEffort } from "../../lib/radar/llm";
import { openRunLedger } from "./ledger";
import { classifyPosts, outsideUsCanada, type XPost } from "../../lib/radar/x-signals";
import { headlineToRaise } from "../../lib/radar/news";
import { checkBeforePublish, labelStatements, type StatementLabel } from "../../lib/people/scan";

type Fixture = {
  posts: Array<{ id: string; handle: string; text: string; gold: "hiring" | "raise" | "other" | "skip"; gold_country: string | null }>;
  headlines: Array<{ id: string; title: string; gold: boolean; gold_company: string | null; gold_country: string | null }>;
};

type LinkedInFixture = { posts: Array<{ id: string; title: string; company: string; text: string; good: boolean; why: string | null }> };

// The owner's chosen set (2026-12-30). Name any other model to them before adding it.
const DEFAULT_CANDIDATES = [
  "deepseek-off=^deepseek/deepseek-v4\\.1-flash-1214$@none",
  "deepseek-low=^deepseek/deepseek-v4\\.1-flash-1214$@low",
  "deepseek-max=^deepseek/deepseek-v4\\.1-flash-1214$@max",
  "muse-ember-low=^meta/muse-ember-1\\.1$@low",
];

// Monthly volumes at the current schedules (see docs/radar.md): X every 2 days
// at ~120 searches x ~20 posts, of which ~70% reach the LLM; news ~30 headlines
// a day, ~45% pass the keyword screen.
const X_POSTS_TO_LLM_PER_MONTH = 15 * 120 * 20 * 0.7;
const NEWS_TO_LLM_PER_MONTH = 30 * 30 * 0.45;

const MAX_RUN_USD = Math.min(1, Number(process.env.BENCH_MAX_USD) || 0.15);

/** The two readings of a LinkedIn post: does the first one lose good posts, and does the second one stop bad ones? */
async function linkedInScore(fixture: LinkedInFixture, deps: LlmDeps, usage: { usd: number }) {
  const posts: XPost[] = fixture.posts.map((post) => ({
    id: post.id, url: `https://www.linkedin.com/posts/${post.id}`, text: post.text, authorHandle: `in/${post.id}`, authorName: "Test Person",
    authorBio: post.title, authorWebsite: null, postedAt: "2026-12-29T00:00:00Z", links: [], isReply: false,
  }));
  const good = new Set(fixture.posts.filter((post) => post.good).map((post) => post.id));
  const before = usage.usd;
  const { labels, failed } = await labelStatements(posts, deps, "linkedin");
  const readUsd = usage.usd - before;
  // The second reading gets every post that names a company, so that each model is judged on the same posts.
  const named = fixture.posts.filter((post) => post.company);
  const checked = await checkBeforePublish(named.map((post) => ({
    post: posts.find((item) => item.id === post.id)!,
    label: { id: post.id, company: post.company, title: post.title, place: null, country: null, roles: [], contact: null, confidence: 90 } satisfies StatementLabel,
  })), deps);
  const list = (ids: string[]) => ids.join(" ") || "-";
  const refused = named.filter((post) => post.good && checked.checks.get(post.id)?.publish !== true);
  return [
    `  LinkedIn first reading: lost good ${list([...good].filter((id) => !labels.has(id)))} | kept bad ${list([...labels.keys()].filter((id) => !good.has(id)))} | no answer ${failed.length} | $${readUsd.toFixed(5)}`,
    `  LinkedIn publish check: refused good ${list(refused.map((post) => `${post.id} (${checked.checks.get(post.id)?.reason || "no answer"})`))} | passed bad ${list(named.filter((post) => !post.good && checked.checks.get(post.id)?.publish).map((post) => post.id))} | no answer ${checked.failed.length} | $${(usage.usd - before - readUsd).toFixed(5)}`,
  ];
}

async function openRouterModels() {
  const response = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(30_000) });
  const payload = await response.json() as { data: Array<{ id: string; pricing?: Record<string, string> }> };
  return payload.data;
}

async function main() {
  const base = llmConfigFromEnv(process.env);
  if (!base || !base.baseUrl.includes("openrouter.ai")) throw new Error("Set LLM_API_KEY to an OpenRouter key");
  const fixture = JSON.parse(await readFile("evals/fixtures/llm-bench.json", "utf8")) as Fixture;
  const linkedIn = JSON.parse(await readFile("evals/fixtures/linkedin-bench.json", "utf8")) as LinkedInFixture;
  const models = await openRouterModels();
  const candidates = (process.env.BENCH_MODELS?.trim() ? process.env.BENCH_MODELS.split(",") : DEFAULT_CANDIDATES).map((entry) => {
    const [label, rest] = entry.split("=");
    const [pattern, effort] = rest.split("@");
    return { label, pattern: new RegExp(pattern, "i"), effort: (effort || "default") as ReasoningEffort };
  });
  const posts: XPost[] = fixture.posts.map((post) => ({
    id: post.id, url: `https://x.com/${post.handle}/status/${post.id}`, text: post.text, authorHandle: post.handle,
    authorName: post.handle, authorBio: "", authorWebsite: null, postedAt: "2026-12-10T00:00:00Z", links: [], isReply: false,
  }));
  const ledger = await openRunLedger({ runKey: `llm-bench:${new Date().toISOString().replace(/[:.]/g, "-")}`, env: process.env });
  const spentBefore = await ledger.spentThisMonth("llm");
  if (!Number.isFinite(spentBefore)) throw new Error("Month-to-date spend is unknown, so the bench does not start.");
  const rows: string[] = [];
  await Promise.all(candidates.map(async (candidate) => {
    const found = models.filter((model) => candidate.pattern.test(model.id)).sort((a, b) => a.id.length - b.id.length)[0];
    if (!found) { rows.push(`${candidate.label}: not on OpenRouter (${candidate.pattern})`); return; }
    const config: LlmConfig = { ...base, models: { fast: found.id, smart: found.id }, backups: [], reasoningEffort: candidate.effort, sameEffort: true, hostsOff: candidate.label.includes("nobaidu") ? ["baidu"] : base.hostsOff, monthlyBudgetUsd: Math.min(base.monthlyBudgetUsd, spentBefore + MAX_RUN_USD) };
    const usage = { calls: 0, usd: 0, reasoning: 0, completion: 0, errors: [] as string[], hosts: {} as Record<string, number>, x: 0, news: 0 };
    let phase: "x" | "news" = "x";
    const deps: LlmDeps = {
      config, cache: memoryLlmCache(), ledger,
      onUsage: (item) => { usage.calls += 1; usage.usd += item.costUsd; usage.reasoning += item.reasoningTokens; usage.completion += item.completionTokens; usage[phase] += item.costUsd; usage.hosts[item.provider || "?"] = (usage.hosts[item.provider || "?"] || 0) + 1; },
      onError: (reason) => usage.errors.push(reason.slice(0, 120)),
    };
    const started = Date.now();
    const labels = await classifyPosts(posts, deps, { allToLlm: true });
    phase = "news";
    const verdicts = [];
    for (const item of fixture.headlines) {
      const result = await headlineToRaise({ title: item.title, link: "https://example.com/a", pubDate: "", description: "" }, "bench", deps, new Date());
      verdicts.push({ item, result });
    }
    const xNewsUsd = usage.usd;
    const linkedInRows = await linkedInScore(linkedIn, deps, usage);
    // --- score
    const scored = fixture.posts.filter((post) => post.gold !== "skip");
    const exact = scored.filter((post) => labels.get(post.id)?.kind === post.gold).length;
    const prf = (kind: "hiring" | "raise") => {
      const predicted = scored.filter((post) => labels.get(post.id)?.kind === kind);
      const actual = scored.filter((post) => post.gold === kind);
      const hit = predicted.filter((post) => post.gold === kind).length;
      return { p: predicted.length ? hit / predicted.length : 0, r: actual.length ? hit / actual.length : 0, fp: predicted.filter((post) => post.gold !== kind).map((post) => `@${post.handle}`), fn: actual.filter((post) => labels.get(post.id)?.kind !== kind).map((post) => `@${post.handle}`) };
    };
    const hiring = prf("hiring");
    const raise = prf("raise");
    const located = fixture.posts.filter((post) => post.gold_country);
    const locOk = located.filter((post) => outsideUsCanada(labels.get(post.id)?.country) === (post.gold_country === "other")).length;
    const newsOk = verdicts.filter(({ item, result }) => Boolean(result.raise || result.outside) === item.gold).length;
    const newsNames = verdicts.filter(({ item, result }) => item.gold_company && (result.raise?.companyName || "").toLowerCase().includes(item.gold_company.toLowerCase().split(" ")[0])).length;
    const newsLoc = verdicts.filter(({ item }) => item.gold && item.gold_country).filter(({ item, result }) => (item.gold_country === "other") === Boolean(result.outside)).length;
    const perXPost = usage.x / posts.length;
    const llmHeadlines = verdicts.filter(({ result }) => result.via === "llm").length || 1;
    const perHeadline = usage.news / llmHeadlines;
    const monthly = perXPost * X_POSTS_TO_LLM_PER_MONTH + perHeadline * NEWS_TO_LLM_PER_MONTH;
    const price = found.pricing || {};
    rows.push([
      `${candidate.label} (${found.id} @${candidate.effort}; list $${(Number(price.prompt || 0) * 1e6).toFixed(3)}/$${(Number(price.completion || 0) * 1e6).toFixed(3)} per M)`,
      `  X exact ${exact}/${scored.length} (failed batches ${labels.llmFallbackBatches}) | hiring P ${hiring.p.toFixed(2)} R ${hiring.r.toFixed(2)} | raise P ${raise.p.toFixed(2)} R ${raise.r.toFixed(2)} | location ${locOk}/${located.length}`,
      `  news ${newsOk}/${fixture.headlines.length} correct, names ${newsNames}/3, location ${newsLoc}/2`,
      `  hiring FP ${hiring.fp.join(" ") || "-"} | FN ${hiring.fn.join(" ") || "-"}`,
      `  raise FP ${raise.fp.join(" ") || "-"} | FN ${raise.fn.join(" ") || "-"}`,
      ...linkedInRows,
      `  X and headlines $${xNewsUsd.toFixed(5)} | hosts ${JSON.stringify(usage.hosts)} | cut off ${usage.errors.filter((error) => error.includes("finish=length")).length} of ${usage.calls}`,
      `  cost $${usage.usd.toFixed(5)} (${usage.calls} calls, ${usage.reasoning}/${usage.completion} reasoning/output tokens) | ~$${monthly.toFixed(2)}/mo | ${((Date.now() - started) / 1000).toFixed(0)}s | errors ${usage.errors.length ? [...new Set(usage.errors)].slice(0, 3).join(" ; ") : 0}`,
    ].join("\n"));
    console.log(rows.at(-1));
  }));
  await ledger.save();
  console.log(`\n===== bench summary =====\n${rows.join("\n")}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
