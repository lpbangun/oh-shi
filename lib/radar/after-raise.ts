/**
 * What startups posted in the 30 days after a raise, by round.
 *
 * Counted on 2026-12-23 from 94 raised companies whose own job board we read and that
 * posted at least one job in those 30 days. It is a fact about other companies, not a
 * forecast: a separate list for each round did not predict better than one list for all.
 * Jobs that closed before the count are missing.
 */
export const AFTER_RAISE_COUNTED_ON = "2026-12-23";
/** Older raises are past the 30 days that we counted, plus time for a slow start. */
export const AFTER_RAISE_MAX_DAYS = 90;

const AFTER_RAISE: Record<string, { companies: number; posted: [role: string, companies: number][] }> = {
  seed: { companies: 18, posted: [["Software engineering", 9], ["Customer and solutions", 5], ["Operations", 4], ["Sales", 4]] },
  series_a: { companies: 35, posted: [["Sales", 13], ["Software engineering", 13], ["Product and design", 10]] },
  series_b: { companies: 28, posted: [["Software engineering", 16], ["Sales", 11], ["AI, research and data", 10], ["Marketing", 10]] },
  series_c: { companies: 13, posted: [["Software engineering", 8], ["Operations", 6], ["Sales", 5]] },
};

export function afterRaise(raise: { roundType: string; roundInferred: boolean; announcedOn: string } | null, now: Date) {
  if (!raise || raise.roundInferred || !Object.hasOwn(AFTER_RAISE, raise.roundType)) return null;
  const days = (now.getTime() - Date.parse(raise.announcedOn)) / 86_400_000;
  return days >= 0 && days <= AFTER_RAISE_MAX_DAYS ? AFTER_RAISE[raise.roundType] : null;
}
