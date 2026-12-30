/**
 * One OpenAI-compatible chat client for every LLM job in the radar pipeline.
 *
 * Configuration comes only from environment variables, never from code or
 * chat: LLM_BASE_URL, LLM_API_KEY, LLM_MODEL_FAST, LLM_MODEL_SMART,
 * LLM_MODEL_BACKUPS (names with commas, or "none"), LLM_HOSTS_OFF, LLM_MONTHLY_BUDGET_USD, LLM_PRICE_IN_PER_M, LLM_PRICE_OUT_PER_M.
 * Defaults target DeepSeek's API (deepseek-flash), or OpenRouter's
 * deepseek/deepseek-v4.1-flash when the key is an OpenRouter key (sk-or-).
 * Any OpenAI-compatible gateway works, including OpenCode Zen and the
 * Command Code provider API.
 *
 * Every call is cached by input hash and checked against a spend ledger, for
 * its own budget and for the cap shared by all paid calls (PAID_MONTHLY_CAP_USD).
 * "llm" in PAID_STEPS_OFF turns it off. With
 * no key, an exhausted budget, or a provider failure, callers get `null` and
 * must use their deterministic fallback, so the pipeline never stops.
 */
import { paidStepsOff, type SpendLedger } from "./spend";

export type LlmTier = "fast" | "smart";

export type LlmConfig = {
  baseUrl: string;
  apiKey: string;
  models: Record<LlmTier, string>;
  /** Asked in this order when the model gives an error or an answer that we cannot use. */
  backups: string[];
  monthlyBudgetUsd: number;
  priceInPerM: number;
  priceOutPerM: number;
  userAgent: string;
  /** OpenRouter reasoning effort; "none" sends no reasoning field. */
  reasoningEffort: ReasoningEffort;
  /** Uses reasoningEffort for every task, also for one that names its own level. The bench sets it. */
  sameEffort?: boolean;
  /** OpenRouter hosts that never get our text (LLM_HOSTS_OFF, names with commas). */
  hostsOff?: string[];
  /** Extra max_tokens headroom for reasoning when it is on. */
  reasoningTokenBudget: number;
};

export type LlmCache = {
  get(key: string): Promise<string | null>;
  set(key: string, task: string, model: string, value: string): Promise<void>;
};

export type LlmResult<T> = {
  value: T | null;
  source: "llm" | "cache" | "fallback";
  reason?: "no_key" | "budget" | "provider_error" | "invalid_output";
  costUsd: number;
};

type Env = Record<string, string | undefined>;

/** "default" sends no reasoning field (the model's own default); "none" turns reasoning off. */
export type ReasoningEffort = "default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const REASONING_EFFORTS = new Set(["default", "none", "minimal", "low", "medium", "high", "xhigh", "max"]);

export type LlmUsage = {
  task: string; model: string; provider: string | null;
  promptTokens: number; completionTokens: number; reasoningTokens: number;
  costUsd: number; costReported: boolean;
};

function positive(value: string | undefined, fallback: number) {
  // Unset GitHub variables arrive as empty strings; treat them as unset.
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Money kept for the daily X and LinkedIn post scans: LLM_RESERVE_USD_PER_DAY for
 * each day left in the month, today included. The scans leave it unset; every
 * other AI job sets it, so none of them can use the money that the scans need.
 */
export function llmReserveUsd(env: Env, now = new Date()) {
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  return positive(env.LLM_RESERVE_USD_PER_DAY, 0) * (daysInMonth - now.getUTCDate() + 1);
}

/** True when this job may make no more AI calls this month: its own AI limit, or the limit for all paid calls. */
export async function aiMoneyUsed(config: Pick<LlmConfig, "monthlyBudgetUsd">, ledger: Pick<SpendLedger, "spentThisMonth" | "spentTotal" | "totalCapUsd">) {
  return await ledger.spentThisMonth("llm") >= config.monthlyBudgetUsd || await ledger.spentTotal() >= ledger.totalCapUsd;
}

/** Approved by the owner. DeepSeek V4.1 Flash is the most expensive model that we may use. */
const OPENROUTER_BACKUPS = "tencent/hy4.1-flash,deepseek/deepseek-v4.1-flash-1017";
/** About three times cheaper, but the other hosts cost less than $0.50 a month more (measured 2026-12-30). "none" lets every host in. */
const OPENROUTER_HOSTS_OFF = "baidu";
/** Added to a model's name in the ledger: calls with no usable answer. They have a row of their own, and the alarm reads it. */
export const FAILED_MARK = " (failed)";

export function llmConfigFromEnv(env: Env, now = new Date()): LlmConfig | null {
  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey || paidStepsOff(env).has("llm")) return null;
  // OpenRouter keys start with sk-or-: default to OpenRouter and its DeepSeek
  // Flash id so only LLM_API_KEY needs setting.
  const openRouterKey = apiKey.startsWith("sk-or-");
  const defaultBase = openRouterKey ? "https://openrouter.ai/api/v1" : "https://api.deepseek.com";
  // deepseek-flash on DeepSeek's own API is served by V4.1-Flash-1017.
  const defaultModel = openRouterKey ? "deepseek/deepseek-v4.1-flash-1214" : "deepseek-flash";
  const effort = (env.LLM_REASONING_EFFORT?.trim().toLowerCase() || (openRouterKey ? "max" : "default"));
  return {
    baseUrl: (env.LLM_BASE_URL?.trim() || defaultBase).replace(/\/+$/, ""),
    apiKey,
    models: {
      fast: env.LLM_MODEL_FAST?.trim() || defaultModel,
      smart: env.LLM_MODEL_SMART?.trim() || env.LLM_MODEL_FAST?.trim() || defaultModel,
    },
    backups: (env.LLM_MODEL_BACKUPS?.trim() || (openRouterKey ? OPENROUTER_BACKUPS : "none")).split(",").map((name) => name.trim()).filter((name) => name && name !== "none"),
    monthlyBudgetUsd: Math.max(0, positive(env.LLM_MONTHLY_BUDGET_USD, 8) - llmReserveUsd(env, now)),
    // Peak-hour DeepSeek Flash list prices: conservative for budgeting.
    priceInPerM: positive(env.LLM_PRICE_IN_PER_M, 0.3),
    priceOutPerM: positive(env.LLM_PRICE_OUT_PER_M, 1.2),
    userAgent: env.LLM_USER_AGENT?.trim() || "ohshi-radar/1.0",
    reasoningEffort: REASONING_EFFORTS.has(effort) ? effort as ReasoningEffort : "default",
    hostsOff: (env.LLM_HOSTS_OFF?.trim() || (openRouterKey ? OPENROUTER_HOSTS_OFF : "none")).split(",").map((name) => name.trim()).filter((name) => name && name !== "none"),
    reasoningTokenBudget: positive(env.LLM_REASONING_MAX_TOKENS, 12_000),
  };
}

/** DeepSeek charges half outside 01-04 and 06-10 UTC on weekdays. */
export function isDeepSeekPeak(at: Date) {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = at.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

export async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function memoryLlmCache(): LlmCache & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    async get(key) { return entries.get(key) ?? null; },
    async set(key, _task, _model, value) { entries.set(key, value); },
  };
}

/** Pull the first JSON object or array out of a model reply. */
export function parseJsonReply(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : text).trim();
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error("no_json_in_reply");
  const open = body[start];
  const close = open === "{" ? "}" : "]";
  const end = body.lastIndexOf(close);
  if (end <= start) throw new Error("no_json_in_reply");
  return JSON.parse(body.slice(start, end + 1));
}

export type JsonTask<T> = {
  task: string;
  tier?: LlmTier;
  system: string;
  user: string;
  maxTokens?: number;
  /** The thinking level that tests showed is enough for this task, when it is not the level of the run. */
  effort?: ReasoningEffort;
  validate: (value: unknown) => T | null;
};

export type LlmDeps = {
  config: LlmConfig | null;
  cache: LlmCache;
  ledger: SpendLedger;
  fetcher?: typeof fetch;
  /** Called after every billed call, for run logs. */
  onUsage?: (usage: LlmUsage) => void;
  /** Called with a short reason when a provider call fails, for run logs. */
  onError?: (reason: string) => void;
};

function isOpenRouter(config: LlmConfig) {
  return config.baseUrl.includes("openrouter.ai");
}

/** Asks the model of the job, then its backups. The one place for backups: jobs do not add their own. */
export async function completeJson<T>(job: JsonTask<T>, deps: LlmDeps): Promise<LlmResult<T>> {
  const config = deps.config;
  if (!config) return { value: null, source: "fallback", reason: "no_key", costUsd: 0 };
  const first = config.models[job.tier || "fast"];
  let last: LlmResult<T> = { value: null, source: "fallback", reason: "provider_error", costUsd: 0 };
  for (const model of [...new Set([first, ...config.backups])]) {
    const { tryNext, ...result } = await askModel(job, deps, config, model);
    last = { ...result, costUsd: last.costUsd + result.costUsd };
    if (result.reason === "provider_error" || result.reason === "invalid_output") {
      await deps.ledger.record({ kind: "llm", provider: `${model}${FAILED_MARK}`, usd: 0, units: 1, note: job.task });
    }
    if (result.value !== null || !tryNext) break;
  }
  return last;
}

async function askModel<T>(job: JsonTask<T>, deps: LlmDeps, config: LlmConfig, model: string): Promise<LlmResult<T> & { tryNext?: boolean }> {
  const key = await sha256Hex(JSON.stringify([job.task, model, job.system, job.user]));
  const cached = await deps.cache.get(key);
  if (cached !== null) {
    try {
      const value = job.validate(JSON.parse(cached));
      if (value !== null) return { value, source: "cache", costUsd: 0 };
    } catch {
      // A corrupt cache entry falls through to a fresh call.
    }
  }
  if (await aiMoneyUsed(config, deps.ledger)) {
    return { value: null, source: "fallback", reason: "budget", costUsd: 0 };
  }
  const fetcher = deps.fetcher || fetch;
  // Many models think by default, so only "none" goes without headroom.
  // Hy4.1 Flash is as good as DeepSeek without thinking. With it, 16 of 37 checks got no answer (2026-12-30).
  const wanted = (!config.sameEffort && job.effort) || config.reasoningEffort;
  const effort = !config.sameEffort && model.startsWith("tencent/") ? "none" : wanted;
  const reasoning = effort !== "none";
  let response: Response;
  try {
    response = await fetcher(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": config.userAgent,
        ...(isOpenRouter(config) ? { "X-Title": "OH SHI radar" } : {}),
      },
      body: JSON.stringify({
        model,
        // OpenRouter: route to the cheapest provider serving this model, and
        // keep the reasoning trace out of the reply (it is still billed).
        ...(isOpenRouter(config) ? { provider: { sort: "price", ...(config.hostsOff?.length ? { ignore: config.hostsOff } : {}) }, usage: { include: true } } : {}),
        ...(isOpenRouter(config) && effort !== "default"
          ? { reasoning: effort === "none" ? { effort } : { effort, exclude: true } } : {}),
        temperature: 0,
        // Reasoning tokens share max_tokens with the answer, so leave room.
        max_tokens: (job.maxTokens || 800) + (reasoning ? config.reasoningTokenBudget : 0),
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `${job.system}\nReply with one JSON object only.` },
          { role: "user", content: job.user },
        ],
      }),
      // A 20-post batch at max reasoning can take over a minute.
      signal: AbortSignal.timeout(reasoning ? 240_000 : 60_000),
    });
  } catch (error) {
    deps.onError?.(`network: ${(error as Error).message}`);
    return { value: null, source: "fallback", reason: "provider_error", costUsd: 0, tryNext: true };
  }
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.text()).slice(0, 200); } catch { /* released */ }
    deps.onError?.(`HTTP ${response.status}: ${detail}`);
    // A refused key or an empty account stops every model.
    return { value: null, source: "fallback", reason: "provider_error", costUsd: 0, tryNext: ![401, 402].includes(response.status) };
  }
  let payload: {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    provider?: string;
    usage?: {
      prompt_tokens?: number; completion_tokens?: number; cost?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };
  try {
    payload = await response.json();
  } catch (error) {
    deps.onError?.(`bad_json_body: ${(error as Error).message.slice(0, 80)}`);
    return { value: null, source: "fallback", reason: "provider_error", costUsd: 0, tryNext: true };
  }
  const usage = payload.usage || {};
  // OpenRouter reports the billed cost; otherwise estimate from list prices.
  const costReported = typeof usage.cost === "number" && Number.isFinite(usage.cost);
  const costUsd = costReported ? usage.cost! : ((usage.prompt_tokens || 0) * config.priceInPerM +
    (usage.completion_tokens || 0) * config.priceOutPerM) / 1_000_000;
  deps.onUsage?.({
    task: job.task, model, provider: payload.provider || null,
    promptTokens: usage.prompt_tokens || 0, completionTokens: usage.completion_tokens || 0,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens || 0, costUsd, costReported,
  });
  await deps.ledger.record({ kind: "llm", provider: model, usd: costUsd, units: 1, note: job.task });
  try {
    const parsed = parseJsonReply(payload.choices?.[0]?.message?.content || "");
    const value = job.validate(parsed);
    if (value === null) {
      deps.onError?.(`invalid_output [provider:${payload.provider || "?"}]`);
      return { value: null, source: "fallback", reason: "invalid_output", costUsd, tryNext: true };
    }
    await deps.cache.set(key, job.task, model, JSON.stringify(parsed));
    return { value, source: "llm", costUsd };
  } catch {
    const choice = payload.choices?.[0];
    deps.onError?.(`unparseable_output [provider:${payload.provider || "?"}] (finish=${choice?.finish_reason || "?"}): ${(choice?.message?.content || "").slice(0, 60)}`);
    return { value: null, source: "fallback", reason: "invalid_output", costUsd, tryNext: true };
  }
}
