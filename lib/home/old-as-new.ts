/**
 * Open jobs that show a new date but were first posted at least 30 days before it.
 * Dates only: a new date can be a small edit or an automatic update.
 */
import { SHOWN_AS_NEW_MIN_DAYS } from "../listing-dates";
import { MAX_AGE_DAYS } from "./listing-rules";

/** When a company changes this many old jobs on one day, the change looks automatic. We do not show those jobs. */
export const SAME_DAY_AUTOMATIC = 5;
/** An example shows a date that looks new today. */
const LOOKS_NEW_DAYS = 14;
const CANDIDATES = 30;
const DAY = 86_400_000;

export type OldAsNewRow = {
  id: string; title: string; company: string; slug: string; domain: string | null;
  published: string | null; seen: string; updated: string | null;
};
export type OldJob = { id: string; slug: string; company: string; domain: string; title: string; first: string; shown: string };
/** `examples`: one job for each company, the oldest first. */
export type OldAsNew = { total: number; examples: OldJob[] };

export function oldAsNew(rows: OldAsNewRow[], now = Date.now()): OldAsNew {
  const all: OldJob[] = [];
  for (const row of rows) {
    const first = Math.min(...[row.published, row.seen].map((value) => Date.parse(value || "")).filter(Number.isFinite));
    const shown = Date.parse(row.updated || "");
    if (!Number.isFinite(first) || !Number.isFinite(shown) || shown > now || now - first > MAX_AGE_DAYS * DAY) continue;
    if (Math.floor((shown - first) / DAY) < SHOWN_AS_NEW_MIN_DAYS) continue;
    all.push({ id: row.id, slug: row.slug, company: row.company, domain: row.domain || "", title: row.title.trim(), first: new Date(first).toISOString(), shown: new Date(shown).toISOString() });
  }
  const examples = [...Map.groupBy(all, (job) => `${job.slug} ${job.shown.slice(0, 10)}`).values()]
    .filter((day) => day.length < SAME_DAY_AUTOMATIC).flat()
    .filter((job) => now - Date.parse(job.shown) <= LOOKS_NEW_DAYS * DAY)
    .sort((a, b) => a.first.localeCompare(b.first));
  const slugs = new Set<string>();
  return { total: all.length, examples: examples.filter((job) => !slugs.has(job.slug) && slugs.add(job.slug)).slice(0, CANDIDATES) };
}
