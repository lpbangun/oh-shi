/**
 * Month-to-date spend per paid dependency. Each run starts from the stored
 * month-to-date total and refuses calls that would cross a cap, so a bug or
 * a retry storm cannot run up a bill. Treg's own per-customer daily cap is the
 * second, server-side backstop.
 *
 * PAID_MONTHLY_CAP_USD is the one limit shared by every paid data and AI call
 * (hosting is not in it). The per-kind and per-step caps sit under it, so many
 * small tools cannot add up to a large bill. 0 stops all paid calls.
 */
export type SpendKind = "llm" | "treg";

export type SpendRecord = {
  kind: SpendKind;
  provider: string;
  usd: number;
  units: number;
  note?: string;
};

/** Set by the owner on 2026-12-30: $10 here plus $5 for Cloudflare keeps the total at $15. */
export const DEFAULT_TOTAL_CAP_USD = 10;

type Env = Record<string, string | undefined>;

/** Unset means the default. A value that is not a number stops paid calls. */
export function totalCapFromEnv(env: Env) {
  const raw = env.PAID_MONTHLY_CAP_USD?.trim();
  if (!raw) return DEFAULT_TOTAL_CAP_USD;
  const cap = Number(raw);
  return Number.isFinite(cap) && cap >= 0 ? cap : 0;
}

/** PAID_STEPS_OFF is a comma-separated list of step names, for example "x-search,llm". */
export function paidStepsOff(env: Env): ReadonlySet<string> {
  return new Set((env.PAID_STEPS_OFF || "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean));
}

export type SpendLedger = {
  totalCapUsd: number;
  spentThisMonth(kind: SpendKind): Promise<number>;
  spentOnProvider(provider: string): Promise<number>;
  /** All kinds together, for the shared cap. */
  spentTotal(): Promise<number>;
  record(entry: SpendRecord): Promise<void>;
};

export function monthKey(at = new Date()) {
  return at.toISOString().slice(0, 7);
}

export function memorySpendLedger(
  opening: Partial<Record<SpendKind, number>> & { byProvider?: Array<{ provider: string; usd: number }> } = {},
  totalCapUsd = DEFAULT_TOTAL_CAP_USD
): SpendLedger & { entries: SpendRecord[] } {
  const totals: Record<SpendKind, number> = { llm: opening.llm || 0, treg: opening.treg || 0 };
  const providers = new Map<string, number>();
  for (const row of opening.byProvider || []) providers.set(row.provider, (providers.get(row.provider) || 0) + row.usd);
  const entries: SpendRecord[] = [];
  return {
    entries,
    totalCapUsd,
    async spentThisMonth(kind) { return totals[kind]; },
    async spentOnProvider(provider) { return providers.get(provider) || 0; },
    async spentTotal() { return totals.llm + totals.treg; },
    async record(entry) {
      const usd = Math.max(0, entry.usd);
      totals[entry.kind] += usd;
      providers.set(entry.provider, (providers.get(entry.provider) || 0) + usd);
      entries.push(entry);
    },
  };
}

/** Roll entries up per kind/provider for one compact persisted row each. */
export function summarizeSpend(entries: SpendRecord[]) {
  const rows = new Map<string, { kind: SpendKind; provider: string; usd: number; units: number }>();
  for (const entry of entries) {
    const key = `${entry.kind}:${entry.provider}`;
    const row = rows.get(key) || { kind: entry.kind, provider: entry.provider, usd: 0, units: 0 };
    row.usd += entry.usd;
    row.units += entry.units;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => `${a.kind}:${a.provider}`.localeCompare(`${b.kind}:${b.provider}`));
}
