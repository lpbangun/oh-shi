/** The stops of the round slider, in order. The last stop holds every later round. */
export const ROUND_STOPS = [
  { key: "pre_seed", label: "Pre-seed", rounds: ["pre_seed"] },
  { key: "seed", label: "Seed", rounds: ["seed"] },
  { key: "series_a", label: "Series A", rounds: ["series_a"] },
  { key: "series_b", label: "Series B", rounds: ["series_b"] },
  { key: "series_c", label: "Series C", rounds: ["series_c"] },
  { key: "series_d_plus", label: "Series D or later", rounds: ["series_d_plus", "growth", "ipo"] },
] as const;
export const LAST_STOP = ROUND_STOPS.length - 1;
/** Indexes into ROUND_STOPS, from <= to. The full range is never a RoundRange: it is null ("all rounds"). */
export type RoundRange = { from: number; to: number };

function clampStop(value: number): number {
  const rounded = Math.round(value);
  if (Number.isNaN(rounded)) return 0;
  return Math.min(LAST_STOP, Math.max(0, rounded));
}

function stopIndex(key: string | null | undefined): number {
  return ROUND_STOPS.findIndex((stop) => stop.key === key);
}

export function roundRange(from: number, to: number): RoundRange | null {
  const a = clampStop(from);
  const b = clampStop(to);
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  return low === 0 && high === LAST_STOP ? null : { from: low, to: high };
}

export function parseRoundRange(input: { round_from?: string | null; round_to?: string | null; stage?: string | null }): RoundRange | null {
  const from = stopIndex(input.round_from);
  const to = stopIndex(input.round_to);
  if (from < 0 && to < 0) {
    if (input.stage === "early") return roundRange(stopIndex("seed"), stopIndex("series_a"));
    if (input.stage === "late") return roundRange(stopIndex("series_b"), LAST_STOP);
    return null;
  }
  return roundRange(from < 0 ? 0 : from, to < 0 ? LAST_STOP : to);
}

export function roundRangeParams(range: RoundRange | null): { round_from?: string; round_to?: string } {
  if (!range) return {};
  const params: { round_from?: string; round_to?: string } = {};
  if (range.from !== 0) params.round_from = ROUND_STOPS[range.from].key;
  if (range.to !== LAST_STOP) params.round_to = ROUND_STOPS[range.to].key;
  return params;
}

export function roundRangeWords(range: RoundRange | null): string {
  if (!range) return "All rounds";
  const from = ROUND_STOPS[range.from];
  const to = ROUND_STOPS[range.to];
  if (range.from === range.to) return range.from === LAST_STOP ? to.label : `${from.label} only`;
  if (range.to === LAST_STOP) return `${from.label} or later`;
  if (range.from === 0) return `Up to ${to.label}`;
  return `${from.label} to ${to.label}`;
}

export function roundsOf(range: RoundRange): string[] {
  return ROUND_STOPS.slice(range.from, range.to + 1).flatMap((stop) => [...stop.rounds]);
}
