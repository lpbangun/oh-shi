/**
 * Aggregates behind the home page hero and overview. Every figure is computed in
 * D1 with GROUP BY / SUM(CASE) so no job rows are loaded into the worker.
 * "Open" means jobs.status = 'verified_open'. Age = published_at, else first_seen_at.
 */
import { cache } from "react";
import { ensureDatabase } from "../data";
import { ROLE_FAMILIES } from "../job-normalization";
import { recentRaisesStrip, formatAmount, roundLabel } from "../raises-view";
import { getShots } from "./load-shots";
import { dayMonth, MONTHS } from "./day-month";
import { homeCopy } from "./home-copy";

export { dayMonth };

export const WEEKS = 16;
export const DAYS = 28;
export type FamilyGroup = "eng" | "gtm" | "product" | "other";
export const GROUP_LABELS: Record<FamilyGroup, string> = {
  eng: "Engineering", gtm: "GTM", product: "Product and data", other: "Everything else",
};
export const GROUP_ORDER: FamilyGroup[] = ["eng", "gtm", "product", "other"];

export function familyGroup(family: string): FamilyGroup {
  if (family === "Engineering") return "eng";
  if (family === "GTM") return "gtm";
  if (family === "Product" || family === "Data and research") return "product";
  return "other";
}

export type WeekBucket = { start: string; end: string; label: string; total: number; groups: Record<FamilyGroup, number> };
export type FamilyCount = { family: string; count: number; group: FamilyGroup };
export type TopCompany = { name: string; slug: string; domain: string; count: number };
export type AgeBuckets = { under90: number; d90to180: number; d180to365: number; over365: number };
export type HeroTile =
  | { kind: "raise"; company: string; domain: string; slug: string | null; amount: string; round: string; roles: number | null }
  | { kind: "role"; company: string; domain: string; slug: string; id: string; title: string; location: string; date: string };

export type OverviewStats = {
  open: number;
  companies: number;
  /** Published by the company in the last 24 hours; a board we add today does not count. */
  postedDay: number;
  /** Published in the last 7 days, by role family group. */
  fresh: Record<FamilyGroup, number>;
  sources: number;
  over90: number;
  over90Pct: number;
  age: AgeBuckets;
  checkedAt: string | null;
  families: FamilyCount[];
  weeks: WeekBucket[];
  /** The last 28 days, one bucket each. */
  days: WeekBucket[];
  weeksTotal: number;
  weeksSince: string;
  top: TopCompany[];
  tiles: HeroTile[];
};

// Open applications and role pools are not one opening, so no count here includes them.
const OPEN = "jobs.status = 'verified_open' AND COALESCE(jobs.posting_kind, 'role') = 'role'";
const AGE_TS = "COALESCE(NULLIF(jobs.published_at, ''), jobs.first_seen_at)";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
function weekLabel(start: Date, end: Date) {
  const sm = MONTHS[start.getUTCMonth()], em = MONTHS[end.getUTCMonth()];
  return sm === em
    ? `${start.getUTCDate()}–${end.getUTCDate()} ${sm}`
    : `${start.getUTCDate()} ${sm} – ${end.getUTCDate()} ${em}`;
}

/** "1:03 AM" in US Eastern. */
export function formatEt(value: string | null) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.valueOf())) return null;
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(d);
}
/** "today" / "yesterday" / "12 Dec" relative to ET, for the freshness answer. */
export function etDayWord(value: string | null, now = new Date()) {
  if (!value) return "";
  const fmt = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
  const d = new Date(value);
  if (Number.isNaN(d.valueOf())) return "";
  if (fmt(d) === fmt(now)) return "today";
  if (fmt(d) === fmt(addDays(now, -1))) return "yesterday";
  return `on ${dayMonth(value)}`;
}

export const getOverviewStats = cache((db: D1Database) => homeCopy(db, "overview", () => readOverviewStats(db)));

async function readOverviewStats(db: D1Database): Promise<OverviewStats> {
  await ensureDatabase();
  const now = new Date();
  const nowIso = now.toISOString();
  const dayAgo = addDays(now, -1).toISOString();
  const todayUtc = new Date(`${iso(now)}T00:00:00Z`);
  const mondayThis = addDays(todayUtc, -((todayUtc.getUTCDay() + 6) % 7));
  const firstMonday = addDays(mondayThis, -7 * (WEEKS - 1));

  const [totals, boards, fam, weekRows, topRows, roleRows, raises, freshRows, dayRows] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS open, COUNT(DISTINCT jobs.company_id) AS companies,
        SUM(CASE WHEN jobs.published_at >= ?1 AND jobs.published_at <= ?2 THEN 1 ELSE 0 END) AS posted_day,
        SUM(CASE WHEN julianday(?2) - julianday(${AGE_TS}) < 90 THEN 1 ELSE 0 END) AS u90,
        SUM(CASE WHEN julianday(?2) - julianday(${AGE_TS}) >= 90 AND julianday(?2) - julianday(${AGE_TS}) < 180 THEN 1 ELSE 0 END) AS d180,
        SUM(CASE WHEN julianday(?2) - julianday(${AGE_TS}) >= 180 AND julianday(?2) - julianday(${AGE_TS}) < 365 THEN 1 ELSE 0 END) AS d365,
        SUM(CASE WHEN julianday(?2) - julianday(${AGE_TS}) >= 365 THEN 1 ELSE 0 END) AS o365,
        MAX(jobs.last_verified_at) AS checked_at
      FROM jobs WHERE ${OPEN}`).bind(dayAgo, nowIso).first<Record<string, number | string | null>>(),
    // Alone, because the index of the query above has no source_id: together they read each posting with its long text.
    db.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT provider, source_id FROM jobs INDEXED BY jobs_source_status_idx
      WHERE status = 'verified_open')`).first<{ n: number }>(),
    db.prepare(`SELECT jobs.role_family AS family, COUNT(*) AS n FROM jobs WHERE ${OPEN}
      GROUP BY jobs.role_family ORDER BY n DESC`).all<{ family: string; n: number }>(),
    db.prepare(`SELECT date(${AGE_TS}, '-6 days', 'weekday 1') AS wk, jobs.role_family AS family, COUNT(*) AS n
      FROM jobs WHERE ${OPEN} AND date(${AGE_TS}) >= ?1 GROUP BY wk, family`)
      .bind(iso(firstMonday)).all<{ wk: string; family: string; n: number }>(),
    db.prepare(`SELECT c.name, c.slug, c.domain, COUNT(*) AS n FROM jobs
      JOIN companies c ON c.id = jobs.company_id WHERE ${OPEN}
      GROUP BY jobs.company_id ORDER BY n DESC, c.name LIMIT 10`).all<{ name: string; slug: string; domain: string; n: number }>(),
    db.prepare(`SELECT jobs.id, jobs.title, jobs.location, jobs.published_at AS posted, c.name, c.slug, c.domain
      FROM jobs JOIN companies c ON c.id = jobs.company_id WHERE ${OPEN} AND jobs.published_at <= ?1
      ORDER BY jobs.published_at DESC LIMIT 300`).bind(nowIso).all<{ id: string; title: string; location: string; posted: string; name: string; slug: string; domain: string }>(),
    recentRaisesStrip(db, 400),
    db.prepare(`SELECT jobs.role_family AS family, COUNT(*) AS n FROM jobs WHERE ${OPEN} AND jobs.published_at >= ?1 AND jobs.published_at <= ?2
      GROUP BY jobs.role_family`).bind(addDays(now, -7).toISOString(), nowIso).all<{ family: string; n: number }>(),
    db.prepare(`SELECT date(${AGE_TS}) AS day, jobs.role_family AS family, COUNT(*) AS n
      FROM jobs WHERE ${OPEN} AND date(${AGE_TS}) >= ?1 GROUP BY day, family`)
      .bind(iso(addDays(todayUtc, 1 - DAYS))).all<{ day: string; family: string; n: number }>(),
  ]);

  const num = (v: unknown) => Number(v) || 0;
  const open = num(totals?.open);
  const age: AgeBuckets = { under90: num(totals?.u90), d90to180: num(totals?.d180), d180to365: num(totals?.d365), over365: num(totals?.o365) };
  const over90 = age.d90to180 + age.d180to365 + age.over365;

  const known = new Map(fam.results.map((r) => [r.family, r.n]));
  const families: FamilyCount[] = [
    ...ROLE_FAMILIES.map((f) => ({ family: f as string, count: known.get(f) || 0 })),
    ...fam.results.filter((r) => !(ROLE_FAMILIES as readonly string[]).includes(r.family)).map((r) => ({ family: r.family, count: r.n })),
  ].filter((f) => f.count > 0).sort((a, b) => b.count - a.count)
    .map((f) => ({ ...f, group: familyGroup(f.family) }));

  const weeks: WeekBucket[] = Array.from({ length: WEEKS }, (_, i) => {
    const start = addDays(firstMonday, i * 7);
    return {
      start: iso(start), end: iso(addDays(start, 6)), label: weekLabel(start, addDays(start, 6)),
      total: 0, groups: { eng: 0, gtm: 0, product: 0, other: 0 },
    };
  });
  const byStart = new Map(weeks.map((w) => [w.start, w]));
  for (const row of weekRows.results) {
    const w = byStart.get(row.wk);
    if (!w) continue;
    w.groups[familyGroup(row.family)] += row.n;
    w.total += row.n;
  }

  const days: WeekBucket[] = Array.from({ length: DAYS }, (_, i) => {
    const day = addDays(todayUtc, i + 1 - DAYS);
    return { start: iso(day), end: iso(day), label: day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }), total: 0, groups: { eng: 0, gtm: 0, product: 0, other: 0 } };
  });
  const byDay = new Map(days.map((d) => [d.start, d]));
  for (const row of dayRows.results) {
    const d = byDay.get(row.day);
    if (!d) continue;
    d.groups[familyGroup(row.family)] += row.n;
    d.total += row.n;
  }

  const fresh: Record<FamilyGroup, number> = { eng: 0, gtm: 0, product: 0, other: 0 };
  for (const row of freshRows.results) fresh[familyGroup(row.family)] += row.n;

  // Hero tiles: alternate recent raises (with an amount) and newly published roles, one per company.
  const seen = new Set<string>();
  const tiles: HeroTile[] = [];
  const raiseTiles: HeroTile[] = [];
  // Of the last two weeks, a company with open roles helps more than a larger round, and a larger round more than a small one.
  const twoWeeksAgo = iso(addDays(now, -14));
  const roles = (r: (typeof raises)[number]) => (r.hiring.kind === "hiring" ? 1 : 0);
  // A picture of the company's own site makes the card, so those companies come first.
  const shots = await getShots(db);
  const shot = (domain: string | null) => (domain && shots.has(domain) ? 1 : 0);
  const useful = [...raises].sort((a, b) => Number(b.announcedOn >= twoWeeksAgo) - Number(a.announcedOn >= twoWeeksAgo) || shot(b.companyDomain) - shot(a.companyDomain) || roles(b) - roles(a) || (b.amountUsd || 0) - (a.amountUsd || 0));
  for (const r of useful) {
    if (!r.amountUsd || seen.has(r.companyName)) continue;
    seen.add(r.companyName);
    raiseTiles.push({
      kind: "raise", company: r.companyName, domain: r.companyDomain || "", slug: r.companySlug,
      amount: formatAmount(r.amountUsd), round: r.roundType === "unknown" ? "raised" : roundLabel(r.roundType),
      roles: r.hiring.kind === "hiring" ? r.hiring.openRoles : null,
    });
  }
  const roleTiles: HeroTile[] = [];
  for (const r of [...roleRows.results].sort((a, b) => shot(b.domain) - shot(a.domain))) {
    if (seen.has(r.name)) continue;
    seen.add(r.name);
    roleTiles.push({ kind: "role", company: r.name, domain: r.domain, slug: r.slug, id: r.id, title: r.title, location: r.location, date: etDayWord(r.posted, now).replace(/^on /, "") });
  }
  for (let i = 0; i < 24; i++) {
    const a = i % 2 === 0 ? raiseTiles : roleTiles;
    const b = i % 2 === 0 ? roleTiles : raiseTiles;
    const next = a.shift() || b.shift();
    if (next) tiles.push(next);
  }

  return {
    open, companies: num(totals?.companies), postedDay: num(totals?.posted_day), fresh, sources: num(boards?.n),
    over90, over90Pct: open ? Math.round((over90 / open) * 100) : 0, age,
    checkedAt: (totals?.checked_at as string | null) || null,
    families, weeks, days, weeksTotal: weeks.reduce((s, w) => s + w.total, 0), weeksSince: dayMonth(weeks[0].start),
    top: topRows.results.map((r) => ({ name: r.name, slug: r.slug, domain: r.domain, count: r.n })),
    tiles,
  };
}
