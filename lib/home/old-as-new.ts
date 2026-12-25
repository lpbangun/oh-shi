/**
 * Old jobs that look new, as plain facts: the date when a job was first listed,
 * the date that its careers page shows now, and the same job listed many times.
 * Nothing here says that a job is not real. A new date can be a small edit, a
 * person who posts the job again, or an automatic update of the whole board.
 */
import { SHOWN_AS_NEW_MIN_DAYS } from "../listing-dates";

export const SAME_JOB_MIN = 3;
/** When this share of the redated jobs of a company has one date, the date looks automatic. */
const BULK_SHARE = 0.6;
const BULK_MIN = 5;
const DAY = 86_400_000;

export type OldAsNewRow = {
  id: string; title: string; location: string | null; company: string; slug: string; domain: string | null;
  published: string | null; seen: string; updated: string | null;
};
export type Redated = { id: string; title: string; company: string; domain: string; first: string; shown: string; days: number };
export type SameJob = { id: string; title: string; company: string; domain: string; place: string; count: number };
export type OldAsNew = { open: number; redated: number; companies: number; bulk: number; examples: Redated[]; same: SameJob[] };

export function oldAsNew(rows: OldAsNewRow[], max = 6): OldAsNew {
  const redated: Array<Redated & { slug: string }> = [];
  const same = new Map<string, SameJob>();
  for (const row of rows) {
    const key = [row.slug, row.title.trim().toLowerCase(), (row.location || "").trim().toLowerCase()].join("|");
    const group = same.get(key);
    if (group) group.count += 1;
    else same.set(key, { id: row.id, title: row.title, company: row.company, domain: row.domain || "", place: row.location || "", count: 1 });
    const first = Math.min(...[row.published, row.seen].map((value) => Date.parse(value || "")).filter(Number.isFinite));
    const shown = Date.parse(row.updated || "");
    const days = Math.floor((shown - first) / DAY);
    if (!Number.isFinite(days) || days < SHOWN_AS_NEW_MIN_DAYS) continue;
    redated.push({ id: row.id, title: row.title, company: row.company, slug: row.slug, domain: row.domain || "", first: new Date(first).toISOString(), shown: new Date(shown).toISOString(), days });
  }
  const byCompany = Map.groupBy(redated, (row) => row.slug);
  let bulk = 0;
  const examples: Redated[] = [];
  for (const list of byCompany.values()) {
    const top = Math.max(...[...Map.groupBy(list, (row) => row.shown.slice(0, 10)).values()].map((day) => day.length));
    if (top >= BULK_MIN && top >= BULK_SHARE * list.length) { bulk += top; continue; }
    examples.push([...list].sort((a, b) => b.shown.localeCompare(a.shown) || b.days - a.days)[0]);
  }
  return {
    open: rows.length, redated: redated.length, companies: byCompany.size, bulk,
    examples: examples.sort((a, b) => b.shown.slice(0, 10).localeCompare(a.shown.slice(0, 10)) || b.days - a.days).slice(0, max),
    same: [...same.values()].filter((group) => group.count >= SAME_JOB_MIN).sort((a, b) => b.count - a.count || a.company.localeCompare(b.company)).slice(0, 3),
  };
}
