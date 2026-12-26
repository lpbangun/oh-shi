import type { LlmConfig } from "./radar/llm";

/**
 * A decision model answers fixed questions about some facts: a probability of
 * "yes", or one of the named choices. It writes no text. This is the one place
 * that names the model. The owner approved this one (2026-12-26); another
 * model needs a new approval, and its price here.
 */
export const DECISION_MODEL = { id: "google/gemini-decision-2", usdPerMillionTokens: 0.1 } as const;

export type Question =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, string> };
/** `yes` is the probability of yes. A question that the model refuses has neither value: that is "unknown", never "no". */
export type Decision = { yes?: number; choice?: string; probability?: number };
export type Decided = {
  answers: Record<string, Decision> | null;
  /** What the call cost. Null when it can have cost money but we do not know how much. */
  usd: number | null;
};

type Reply = {
  answers?: Record<string, { noul?: unknown; choice?: unknown; probabilities?: Record<string, number> }>;
  usage?: { cost?: number; input_tokens?: number };
};

/** More than a call can cost: real English text has about 4 characters a token. */
export function worstCaseUsd(state: unknown, questions: Record<string, Question>) {
  return ((JSON.stringify(state).length + JSON.stringify(questions).length) / 2.5 + 100) * DECISION_MODEL.usdPerMillionTokens / 1_000_000;
}

/** Only OpenRouter serves the approved model. */
export const canDecide = (config: LlmConfig | null): config is LlmConfig => Boolean(config?.baseUrl.includes("openrouter.ai"));

/** One call. The caller checks the spend limits first and books the cost. */
export async function decide(
  config: Pick<LlmConfig, "baseUrl" | "apiKey" | "userAgent">, state: unknown, questions: Record<string, Question>,
  { timeoutMs = 30_000, fetcher = fetch }: { timeoutMs?: number; fetcher?: typeof fetch } = {}
): Promise<Decided> {
  let reply: Reply;
  try {
    const response = await fetcher(`${config.baseUrl}/decisions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json", "User-Agent": config.userAgent },
      body: JSON.stringify({ model: DECISION_MODEL.id, state, questions }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // A refused request is not billed.
    if (!response.ok) return { answers: null, usd: 0 };
    reply = await response.json() as Reply;
  } catch {
    return { answers: null, usd: null };
  }
  const { cost, input_tokens: tokens } = reply.usage || {};
  const usd = typeof cost === "number" ? cost : typeof tokens === "number" ? tokens * DECISION_MODEL.usdPerMillionTokens / 1_000_000 : null;
  if (!reply.answers) return { answers: null, usd };
  return {
    usd,
    answers: Object.fromEntries(Object.entries(reply.answers).map(([key, { noul, choice, probabilities }]) => [key, {
      ...(typeof noul === "number" ? { yes: noul } : {}),
      ...(typeof choice === "string" ? { choice, probability: probabilities?.[choice] } : {}),
    }])),
  };
}
