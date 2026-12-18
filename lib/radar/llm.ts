/**
 * One OpenAI-compatible chat client for every LLM job in the radar pipeline.
 *
 * Configuration comes only from environment variables, never from code or
 * chat: LLM_BASE_URL, LLM_API_KEY, LLM_MODEL_FAST, LLM_MODEL_SMART,
 * LLM_MONTHLY_BUDGET_USD, LLM_PRICE_IN_PER_M, LLM_PRICE_OUT_PER_M.
 * Defaults target DeepSeek's API (deepseek-flash), or OpenRouter's
 * deepseek/deepseek-v4.1-flash when the key is an OpenRouter key (sk-or-).
 * Any OpenAI-compatible gateway works, including OpenCode Zen and the
 * Command Code provider API.
 *
 * Every call is cached by input hash and checked against a spend ledger. With
 * no key, an exhausted budget, or a provider failure, callers get `null` and
 * must use their deterministic fallback, so the pipeline never stops.
 */
import type { SpendLedger } from "./spend";

export type LlmTier = "fast" | "smart";

export type LlmConfig = {
  baseUrl: string;
  apiKey: string;
  models: Record<LlmTier, string>;
  monthlyBudgetUsd: number;
  priceInPerM: number;
  priceOutPerM: number;
  userAgent: string;
  /** OpenRouter reasoning effort; "none" sends no reasoning field. */
  reasoningEffort: ReasoningEffort;
  /** Extra max_tokens headroom for reasoning when it is on. */
  reasoningTokenBudget: number;
  /** OpenRouter provider names to skip (e.g. ones that cut output short). */
  providerIgnore?: string[];
  /** Model to retry once with when a call fails or its reply is cut short. */
  fallbackModel?: string | null;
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

export function llmConfigFromEnv(env: Env): LlmConfig | null {
  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey) return null;
  // OpenRouter keys start with sk-or-: default to OpenRouter and its DeepSeek
  // Flash id so only LLM_API_KEY needs setting.
  const openRouterKey = apiKey.startsWith("sk-or-");
  const defaultBase = openRouterKey ? "https://openrouter.ai/api/v1" : "https://api.deepseek.com";
  // deepseek-flash on DeepSeek's own API is served by V4.1-Flash-1017.
  // OpenRouter default is Flash 1214 (bench 2026-12-18: same accuracy as 1017,
  // ~9% cheaper, 2x faster), with 1017 as the retry model. Some cheap 1214
  // providers cut max-reasoning replies short, so they are skipped by default.
  const defaultModel = openRouterKey ? "deepseek/deepseek-v4.1-flash-1214" : "deepseek-flash";
  const ignoreRaw = env.LLM_PROVIDER_IGNORE?.trim();
  const providerIgnore = ignoreRaw === "none" ? [] : (ignoreRaw || (openRouterKey ? "SiliconFlow,Morph" : ""))
    .split(",").map((name) => name.trim()).filter(Boolean);
  const fallbackRaw = env.LLM_MODEL_FALLBACK?.trim();
  const fallbackModel = fallbackRaw === "none" ? null : fallbackRaw || (openRouterKey ? "deepseek/deepseek-v4.1-flash-1017" : null);
  const effort = (env.LLM_REASONING_EFFORT?.trim().toLowerCase() || (openRouterKey ? "max" : "default"));
  return {
    baseUrl: (env.LLM_BASE_URL?.trim() || defaultBase).replace(/\/+$/, ""),
    apiKey,
    models: {
      fast: env.LLM_MODEL_FAST?.trim() || defaultModel,
      smart: env.LLM_MODEL_SMART?.trim() || env.LLM_MODEL_FAST?.trim() || defaultModel,
    },
    monthlyBudgetUsd: positive(env.LLM_MONTHLY_BUDGET_USD, 3),
    // Peak-hour DeepSeek Flash list prices: conservative for budgeting.
    priceInPerM: positive(env.LLM_PRICE_IN_PER_M, 0.3),
    priceOutPerM: positive(env.LLM_PRICE_OUT_PER_M, 1.2),
    userAgent: env.LLM_USER_AGENT?.trim() || "ohshi-radar/1.0",
    reasoningEffort: REASONING_EFFORTS.has(effort) ? effort as ReasoningEffort : "default",
    reasoningTokenBudget: positive(env.LLM_REASONING_MAX_TOKENS, 12_000),
    providerIgnore,
    fallbackModel,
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

/**
 * One call to the configured model; if it fails or its reply is unusable
 * (e.g. a provider cut it short), one retry with the fallback model.
 */
export async function completeJson<T>(job: JsonTask<T>, deps: LlmDeps): Promise<LlmResult<T>> {
  const first = await completeJsonWith(job, deps, null);
  const config = deps.config;
  const primary = config?.models[job.tier || "fast"];
  if (first.value !== null || !config?.fallbackModel || config.fallbackModel === primary) return first;
  if (first.reason !== "provider_error" && first.reason !== "invalid_output") return first;
  deps.onError?.(`retrying ${job.task} with ${config.fallbackModel}`);
  const second = await completeJsonWith(job, deps, config.fallbackModel);
  return { ...second, costUsd: first.costUsd + second.costUsd };
}

async function completeJsonWith<T>(job: JsonTask<T>, deps: LlmDeps, modelOverride: string | null): Promise<LlmResult<T>> {
  const config = deps.config;
  if (!config) return { value: null, source: "fallback", reason: "no_key", costUsd: 0 };
  const model = modelOverride || config.models[job.tier || "fast"];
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
  const spent = await deps.ledger.spentThisMonth("llm");
  if (spent >= config.monthlyBudgetUsd) {
    return { value: null, source: "fallback", reason: "budget", costUsd: 0 };
  }
  const fetcher = deps.fetcher || fetch;
  // Many models think by default, so only "none" goes without headroom.
  const reasoning = config.reasoningEffort !== "none";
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
        ...(isOpenRouter(config) ? { provider: { sort: "price", ...(config.providerIgnore?.length ? { ignore: config.providerIgnore } : {}) }, usage: { include: true } } : {}),
        ...(isOpenRouter(config) && config.reasoningEffort !== "default"
          ? { reasoning: config.reasoningEffort === "none" ? { effort: "none" } : { effort: config.reasoningEffort, exclude: true } } : {}),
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
    return { value: null, source: "fallback", reason: "provider_error", costUsd: 0 };
  }
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.text()).slice(0, 200); } catch { /* released */ }
    deps.onError?.(`HTTP ${response.status}: ${detail}`);
    return { value: null, source: "fallback", reason: "provider_error", costUsd: 0 };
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
    return { value: null, source: "fallback", reason: "provider_error", costUsd: 0 };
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
      return { value: null, source: "fallback", reason: "invalid_output", costUsd };
    }
    await deps.cache.set(key, job.task, model, JSON.stringify(parsed));
    return { value, source: "llm", costUsd };
  } catch {
    const choice = payload.choices?.[0];
    deps.onError?.(`unparseable_output [provider:${payload.provider || "?"}] (finish=${choice?.finish_reason || "?"}): ${(choice?.message?.content || "").slice(0, 60)}`);
    return { value: null, source: "fallback", reason: "invalid_output", costUsd };
  }
}
