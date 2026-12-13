/**
 * Month-to-date spend per paid dependency. Each run starts from the stored
 * month-to-date total and refuses calls that would cross its cap, so a bug or
 * a retry storm cannot run up a bill. Treg's own per-customer daily cap is the
 * second, server-side backstop.
 */
export type SpendKind = "llm" | "treg";

export type SpendRecord = {
  kind: SpendKind;
  provider: string;
  usd: number;
  units: number;
  note?: string;
};

export type SpendLedger = {
  spentThisMonth(kind: SpendKind): Promise<number>;
  record(entry: SpendRecord): Promise<void>;
};

export function monthKey(at = new Date()) {
  return at.toISOString().slice(0, 7);
}

export function memorySpendLedger(
  opening: Partial<Record<SpendKind, number>> = {}
): SpendLedger & { entries: SpendRecord[] } {
  const totals: Record<SpendKind, number> = { llm: opening.llm || 0, treg: opening.treg || 0 };
  const entries: SpendRecord[] = [];
  return {
    entries,
    async spentThisMonth(kind) { return totals[kind]; },
    async record(entry) {
      totals[entry.kind] += Math.max(0, entry.usd);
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
