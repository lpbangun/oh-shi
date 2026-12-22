/**
 * Weekly recall audit. Fundable (via Treg, $0.06 a row) lists the latest small
 * rounds; we count how many of them our raise list already has. The result is a
 * recall estimate for early rounds, not a source: misses are reported, not stored
 * (vendor rows may need a display license).
 *
 * Recall from one sample of n rows has a wide error band: with 10 rows and 4
 * caught, the 95% Wilson interval is 17%..69%. Read the weekly numbers as a trend.
 */
import { normalizeCompanyName } from "./raises";

export type AuditDeal = { id: string; name: string | null; date: string | null; amountUsd: number | null; round: string | null; description: string; link: string | null };

type RawDeal = {
  id?: string; round_type?: string; date?: string; total_round_raised?: number | string | null;
  deal_descriptions?: { short_description?: string; long_description?: string };
  articles?: Array<{ link?: string; is_primary?: boolean }>;
  company?: { name?: string } | null; company_name?: string;
};

/** Fundable /deals: {data: {deals}} (Treg may wrap it in {output}). */
export function parseFundableDeals(payload: unknown): { deals: AuditDeal[]; total: number | null } {
  const root = payload as { data?: { deals?: RawDeal[] }; output?: { data?: { deals?: RawDeal[] }; deals?: RawDeal[] }; deals?: RawDeal[]; meta?: { total_count?: number } };
  const rows = root?.data?.deals ?? root?.output?.data?.deals ?? root?.output?.deals ?? root?.deals ?? [];
  const deals = (Array.isArray(rows) ? rows : []).map((row): AuditDeal => {
    const amount = Number(row.total_round_raised);
    const primary = (row.articles || []).find((article) => article.is_primary) || row.articles?.[0];
    return {
      id: String(row.id || ""),
      name: row.company?.name || row.company_name || null,
      date: row.date ? String(row.date).slice(0, 10) : null,
      amountUsd: Number.isFinite(amount) && amount > 0 ? amount : null,
      round: row.round_type || null,
      description: `${row.deal_descriptions?.short_description || ""} ${row.deal_descriptions?.long_description || ""}`.replace(/\s+/g, " ").trim(),
      link: primary?.link || null,
    };
  });
  return { deals, total: Number.isFinite(Number(root?.meta?.total_count)) ? Number(root.meta!.total_count) : null };
}

/**
 * A deal is caught when one of our raise names matches its company name, or,
 * when the row has no name, appears in its description (names of 5+ letters
 * only, since the normalized text has no spaces and short names match by chance).
 */
export function auditRecall(deals: AuditDeal[], knownNames: string[]) {
  const known = [...new Set(knownNames.map(normalizeCompanyName).filter((name) => name.length >= 3))];
  const caught: AuditDeal[] = [];
  const missed: AuditDeal[] = [];
  for (const deal of deals) {
    let hit = false;
    if (deal.name) hit = known.includes(normalizeCompanyName(deal.name));
    else {
      const text = normalizeCompanyName(deal.description);
      hit = known.some((name) => name.length >= 5 && text.includes(name));
    }
    (hit ? caught : missed).push(deal);
  }
  const n = deals.length;
  return { n, caught, missed, recall: n ? caught.length / n : null, interval: wilson(caught.length, n) };
}

/** 95% Wilson score interval. */
export function wilson(successes: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.96;
  const p = successes / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}
