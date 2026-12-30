/**
 * Jobs that show a newer date than their first one, and one job title that is posted
 * again and again, as plain counts and dates. Nothing here says that a job is not real:
 * a new date can be a small edit, a person who posts the job again, or an automatic
 * update, and the same title can be several openings.
 */
import { SHOWN_AS_NEW_MIN_DAYS } from "../listing-dates";

export const SAME_JOB_MIN = 3;
/** When a company changes this many old jobs on one day, the change looks automatic. Those jobs do not count for its row. */
export const SAME_DAY_AUTOMATIC = 5;
/** A row needs at least this many jobs with a newer date. */
const COMPANY_MIN = 3;
/** Rows before the check that the job board is the company's own (own-board.ts). */
const CANDIDATES = 30;
const DAY = 86_400_000;

export type OldAsNewRow = {
  id: string; title: string; location: string | null; company: string; slug: string; domain: string | null;
  published: string | null; seen: string; updated: string | null;
};
type Named = { slug: string; company: string; domain: string };
export type Redated = Named & { count: number; open: number };
export type SameJob = Named & { title: string; place: string; count: number; /** First dates of the oldest and the newest post. */ from: string; to: string };
export type OldAsNew = {
  open: number; redated: number; bulk: number;
  /** Job titles with two or more open posts for one place, at all companies. */
  repeated: number;
  companies: Redated[]; same: SameJob[];
};

export function oldAsNew(rows: OldAsNewRow[]): OldAsNew {
  const redated: Array<{ row: OldAsNewRow; day: string }> = [];
  const same = new Map<string, SameJob>();
  const open = new Map<string, number>();
  for (const row of rows) {
    open.set(row.slug, (open.get(row.slug) || 0) + 1);
    const first = Math.min(...[row.published, row.seen].map((value) => Date.parse(value || "")).filter(Number.isFinite));
    if (!Number.isFinite(first)) continue;
    const date = new Date(first).toISOString();
    const key = [row.slug, row.title.trim().toLowerCase(), (row.location || "").trim().toLowerCase()].join("|");
    const group = same.get(key);
    if (group) {
      group.count += 1;
      if (date < group.from) group.from = date;
      if (date > group.to) group.to = date;
    } else same.set(key, { slug: row.slug, company: row.company, domain: row.domain || "", title: row.title.trim(), place: row.location || "", count: 1, from: date, to: date });
    const shown = Date.parse(row.updated || "");
    if (Number.isFinite(shown) && Math.floor((shown - first) / DAY) >= SHOWN_AS_NEW_MIN_DAYS) redated.push({ row, day: new Date(shown).toISOString().slice(0, 10) });
  }
  let bulk = 0;
  const companies: Redated[] = [];
  for (const [slug, list] of Map.groupBy(redated, (item) => item.row.slug)) {
    const alone = [...Map.groupBy(list, (item) => item.day).values()].filter((day) => day.length < SAME_DAY_AUTOMATIC).reduce((sum, day) => sum + day.length, 0);
    bulk += list.length - alone;
    if (alone >= COMPANY_MIN) companies.push({ slug, company: list[0].row.company, domain: list[0].row.domain || "", count: alone, open: open.get(slug) || alone });
  }
  return {
    open: rows.length, redated: redated.length, bulk, repeated: [...same.values()].filter((group) => group.count > 1).length,
    companies: companies.sort((a, b) => b.count - a.count || a.open - b.open || a.slug.localeCompare(b.slug)).slice(0, CANDIDATES),
    same: [...same.values()].filter((group) => group.count >= SAME_JOB_MIN).sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.slug.localeCompare(b.slug)).slice(0, CANDIDATES),
  };
}

/** Only companies whose job board is proven to be their own are named. */
export function nameOnly(data: OldAsNew, own: Set<string>, max = 8): OldAsNew {
  const keep = <T extends Named>(list: T[]) => list.filter((row) => own.has(row.slug)).slice(0, max);
  return { ...data, companies: keep(data.companies), same: keep(data.same) };
}
