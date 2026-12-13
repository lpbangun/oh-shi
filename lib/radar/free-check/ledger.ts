/** Reliability ledger: how often each free method actually answers. */
export type MethodKey = "raise:sec" | "raise:news" | "raise:site" | "headcount:linkedin";
export type AttemptOutcome = "answered" | "blocked" | "error";
export type LedgerRow = { method: string; attempts: number; answered: number; blocked: number; errors: number };

export class Ledger {
  private rows = new Map<string, LedgerRow>();
  record(method: MethodKey, outcome: AttemptOutcome) {
    const row = this.rows.get(method) || { method, attempts: 0, answered: 0, blocked: 0, errors: 0 };
    row.attempts += 1;
    if (outcome === "answered") row.answered += 1;
    else if (outcome === "blocked") row.blocked += 1;
    else row.errors += 1;
    this.rows.set(method, row);
  }
  list(): LedgerRow[] { return [...this.rows.values()].sort((a, b) => a.method.localeCompare(b.method)); }
}

export type Reliability = { method: string; attempts: number; answered: number; blocked: number; errors: number; rate: number | null; recommendPaid: boolean };

/** 7-day history plus this run. Below `minReliability` over at least `minAttempts` tries: recommend (never enable) the paid route. */
export function assessReliability(history: LedgerRow[], current: LedgerRow[], minReliability: number, minAttempts: number): Reliability[] {
  const total = new Map<string, LedgerRow>();
  for (const row of [...history, ...current]) {
    const sum = total.get(row.method) || { method: row.method, attempts: 0, answered: 0, blocked: 0, errors: 0 };
    sum.attempts += row.attempts; sum.answered += row.answered; sum.blocked += row.blocked; sum.errors += row.errors;
    total.set(row.method, sum);
  }
  return [...total.values()].sort((a, b) => a.method.localeCompare(b.method)).map((row) => {
    const rate = row.attempts ? row.answered / row.attempts : null;
    return { ...row, rate, recommendPaid: rate !== null && row.attempts >= minAttempts && rate < minReliability };
  });
}

export const PAID_ROUTE: Record<string, string> = {
  "raise:sec": "Aviato (AVIATO_CONFIRM=on)",
  "raise:news": "Aviato (AVIATO_CONFIRM=on)",
  "raise:site": "Aviato (AVIATO_CONFIRM=on)",
  "headcount:linkedin": "Blitz (HEADCOUNT_PROVIDER=blitz) or the paid headcount job",
};
