import { cache } from "react";
import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { homeCopy } from "./home-copy";
import { BOARD_MIN_ROLES, BOARD_SAME_DATE_SHARE } from "./listing-rules";

/**
 * Long-open numbers for the home page. Neutral facts only: age of a role is
 * published_at when the source gives one, else first_seen_at (same rule as the
 * rest of lib/). Nothing here labels a company.
 *
 * Data-quality exclusions, applied before any figure is computed:
 *  - age under 0 days (future date) or over 5 years (1826 days);
 *  - roles whose date cannot be parsed;
 *  - roles on a board (provider + source) with at least 10 open roles where 60%
 *    or more share one calendar publish date. Those are bulk re-stamps, not
 *    real listing dates.
 */
export const MAX_AGE_DAYS = 1826;
export { BOARD_MIN_ROLES, BOARD_SAME_DATE_SHARE };
export const CONCENTRATION_MIN_ROLES = 20;

export type LongestRole = {
  id: string;
  title: string;
  company: string;
  listedAt: string;
  days: number;
};
export type ConcentrationRow = {
  slug: string;
  name: string;
  domain: string;
  open: number;
  under90: number;
  d90to180: number;
  d180to365: number;
  over365: number;
  share180: number;
};
export type LongOpenData = {
  asOf: string;
  total: number;
  excluded: number;
  over90: number;
  over180: number;
  over365: number;
  editedLate: number;
  longest: LongestRole[];
  concentration: ConcentrationRow[];
};

const CLEAN_CTE = `
WITH base AS (
  SELECT j.id, j.company_id, j.title, j.provider, j.source_id, j.source_updated_at,
    COALESCE(NULLIF(j.published_at, ''), j.first_seen_at) AS ts
  FROM jobs j WHERE j.status = 'verified_open'
    -- "General application" and talent pools stay open on purpose: they are not a long-open role.
    AND COALESCE(j.posting_kind, 'role') = 'role'
), dated AS (
  SELECT *, date(ts) AS d, julianday('now') - julianday(ts) AS age FROM base
), board_totals AS (
  SELECT provider, source_id, COUNT(*) AS n FROM dated GROUP BY provider, source_id
), board_dates AS (
  SELECT provider, source_id, MAX(c) AS top FROM (
    SELECT provider, source_id, d, COUNT(*) AS c FROM dated GROUP BY provider, source_id, d
  ) GROUP BY provider, source_id
), bulk_boards AS (
  SELECT t.provider, t.source_id FROM board_totals t
  JOIN board_dates d ON d.provider = t.provider AND d.source_id = t.source_id
  WHERE t.n >= ${BOARD_MIN_ROLES} AND d.top >= ${BOARD_SAME_DATE_SHARE} * t.n
), clean AS MATERIALIZED (
  SELECT * FROM dated
  WHERE age IS NOT NULL AND age >= 0 AND age <= ${MAX_AGE_DAYS}
    AND NOT EXISTS (SELECT 1 FROM bulk_boards b WHERE b.provider = dated.provider AND b.source_id = dated.source_id)
)`;

async function load(): Promise<LongOpenData> {
  await ensureDatabase();
  const db = env.DB;
  // One statement for all three figures: the list of clean roles is made once, not three times.
  const [figures, all] = await Promise.all([
    db.prepare(`${CLEAN_CTE}
      SELECT (SELECT json_object('total', COUNT(*),
          'over90', SUM(CASE WHEN age > 90 THEN 1 ELSE 0 END),
          'over180', SUM(CASE WHEN age > 180 THEN 1 ELSE 0 END),
          'over365', SUM(CASE WHEN age > 365 THEN 1 ELSE 0 END),
          'editedLate', SUM(CASE WHEN source_updated_at IS NOT NULL AND source_updated_at <> ''
            AND julianday(source_updated_at) - julianday(ts) >= 30 THEN 1 ELSE 0 END))
        FROM clean) AS stats,
      (SELECT json_group_array(json_object('id', id, 'title', title, 'company', company, 'listedAt', listedAt, 'days', days)) FROM (
        SELECT clean.id, clean.title, c.name AS company, clean.ts AS listedAt, CAST(clean.age AS INTEGER) AS days
        FROM clean JOIN companies c ON c.id = clean.company_id
        ORDER BY clean.age DESC, clean.id LIMIT 8)) AS longest,
      (SELECT json_group_array(json_object('slug', slug, 'name', name, 'domain', domain, 'open', open,
          'under90', under90, 'd90to180', d90to180, 'd180to365', d180to365, 'over365', over365)) FROM (
        SELECT c.slug, c.name, c.domain, COUNT(*) AS open,
          SUM(CASE WHEN age <= 90 THEN 1 ELSE 0 END) AS under90,
          SUM(CASE WHEN age > 90 AND age <= 180 THEN 1 ELSE 0 END) AS d90to180,
          SUM(CASE WHEN age > 180 AND age <= 365 THEN 1 ELSE 0 END) AS d180to365,
          SUM(CASE WHEN age > 365 THEN 1 ELSE 0 END) AS over365
        FROM clean JOIN companies c ON c.id = clean.company_id
        GROUP BY c.id HAVING COUNT(*) >= ${CONCENTRATION_MIN_ROLES}
        ORDER BY 1.0 * (SUM(CASE WHEN age > 180 THEN 1 ELSE 0 END)) / COUNT(*) DESC, COUNT(*) DESC, c.id
        LIMIT 8)) AS concentration`).first<{ stats: string; longest: string; concentration: string }>(),
    db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'verified_open'").first<{ n: number }>(),
  ]);
  const stats = JSON.parse(figures?.stats || "{}") as Record<string, number | null>;
  const longest = JSON.parse(figures?.longest || "[]") as LongestRole[];
  const concentration = JSON.parse(figures?.concentration || "[]") as Omit<ConcentrationRow, "share180">[];
  const total = Number(stats.total || 0);
  return {
    asOf: new Date().toISOString(),
    total,
    excluded: Math.max(0, Number(all?.n || 0) - total),
    over90: Number(stats.over90 || 0),
    over180: Number(stats.over180 || 0),
    over365: Number(stats.over365 || 0),
    editedLate: Number(stats.editedLate || 0),
    longest: longest.map((row) => ({ ...row, days: Number(row.days) })),
    concentration: concentration.map((row) => ({
      ...row,
      open: Number(row.open),
      under90: Number(row.under90),
      d90to180: Number(row.d90to180),
      d180to365: Number(row.d180to365),
      over365: Number(row.over365),
      share180: (Number(row.d180to365) + Number(row.over365)) / Number(row.open),
    })),
  };
}

/** Ages count in days, and this is 70% of the database time of the home figures: about 10 times a day is enough. */
const LONG_OPEN_FRESH_MS = 2.25 * 60 * 60_000;
/** Cached per request so LongOpen and HowItWorks share one read. */
export const getLongOpenData = cache(() => homeCopy(env.DB, "long-open", load, LONG_OPEN_FRESH_MS));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(iso: string, withYear = true) {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return "";
  const base = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  return withYear ? `${base} ${date.getUTCFullYear()}` : base;
}
export function longDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "America/New_York" });
}
export const pct = (part: number, whole: number, digits = 0) =>
  whole ? `${(part / whole * 100).toFixed(digits)}%` : "0%";
