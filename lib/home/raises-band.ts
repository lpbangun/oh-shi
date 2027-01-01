/**
 * Read model for the home "raise radar" band. Real rows only: raises from the
 * radar table (US/Canada), matched by domain to tracked companies and their
 * verified-open jobs. Never throws; callers get null when there is no data.
 */
import { cache } from "react";
import { ensureDatabase } from "../data";
import { singleRoleSql } from "../posting-kind";
import { ONLY_A_POST } from "../raise-jobs";
import { ensureRadarSchema } from "../radar/store";
import { ROUND_LABELS } from "../raises-view";
import { homeCopy } from "./home-copy";

export type BandRaise = {
  id: string;
  name: string;
  domain: string | null;
  slug: string | null;
  roundLabel: string;
  amountUsd: number | null;
  announcedOn: string;
  openRoles: number;
  tracked: boolean;
};

export type RaisesBand = {
  windowDays: 30 | 90;
  quarterCount: number;
  monthCount: number;
  monthStart: string;
  raises: BandRaise[];
  /** Companies in the window with live jobs, newest raise first. */
  hiring: BandRaise[];
  /** The last 14 days: the largest rounds of companies with a known site, and the sum of every round. */
  fresh: { raises: BandRaise[]; count: number; totalUsd: number };
  totalUsd: number;
  companyCount: number;
  rolesTotal: number;
  rolesCompanies: number;
  breakdown: Array<{ name: string; roles: number }>;
  top: BandRaise | null;
  coverage: { withRaise: number; tracked: number };
} | null;

type Row = {
  id: string; company_name: string; company_domain: string | null; round_type: string;
  amount_usd: number | null; announced_on: string; c_slug: string | null; open_roles: number | null;
};

const SCOPE = `(r.country IS NULL OR r.country IN ('US','CA')) AND NOT ${ONLY_A_POST}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** One read for each page view: the bar, the figures and the signals all use it. */
export const getRaisesBand = cache((db: D1Database) => homeCopy(db, "raises", () => readRaisesBand(db)));

export async function readRaisesBand(db: D1Database, now = new Date()): Promise<RaisesBand> {
  try {
    await ensureDatabase();
    await ensureRadarSchema(db);
    const day = (n: number) => iso(new Date(now.getTime() - n * 86_400_000));
    const monthStart = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
    const count = async (since: string) => (await db.prepare(
      `SELECT COUNT(*) AS n FROM raises r WHERE r.announced_on >= ? AND r.announced_on <= ? AND ${SCOPE}`,
    ).bind(since, iso(now)).first<{ n: number }>())?.n ?? 0;

    const quarterCount = await count(day(90));
    if (!quarterCount) return null;
    const monthCount = await count(monthStart);
    const month30 = await count(day(30));
    const windowDays: 30 | 90 = month30 > 0 ? 30 : 90;

    // The open roles are counted once for each company that raised, not for each raise or for every company.
    const rows = await db.prepare(`WITH raised AS MATERIALIZED (SELECT DISTINCT r.company_domain AS domain FROM raises r
          WHERE r.announced_on >= ?1 AND r.announced_on <= ?2 AND ${SCOPE} AND r.company_domain IS NOT NULL),
        tracked AS MATERIALIZED (SELECT c.domain, MIN(c.slug) AS slug, COUNT(j.id) AS open_roles
          FROM raised CROSS JOIN companies c ON c.domain = raised.domain
          LEFT JOIN jobs j ON j.company_id = c.id AND +j.status = 'verified_open' AND ${singleRoleSql("j")} GROUP BY c.domain)
      SELECT r.id, r.company_name, r.company_domain, r.round_type, r.amount_usd, r.announced_on, t.slug AS c_slug, t.open_roles
      FROM raises r LEFT JOIN tracked t ON t.domain = r.company_domain
      WHERE r.announced_on >= ?1 AND r.announced_on <= ?2 AND ${SCOPE}
      ORDER BY r.announced_on DESC, r.amount_usd DESC, r.company_name, r.id LIMIT 500`)
      .bind(day(windowDays), iso(now)).all<Row>();

    const all: BandRaise[] = rows.results.map((row) => ({
      id: row.id,
      name: row.company_name,
      domain: row.company_domain,
      slug: row.c_slug,
      roundLabel: ROUND_LABELS[row.round_type] && row.round_type !== "unknown" ? ROUND_LABELS[row.round_type] : "New round",
      amountUsd: row.amount_usd,
      announcedOn: row.announced_on,
      openRoles: row.open_roles ?? 0,
      tracked: Boolean(row.c_slug),
    }));

    // One row per company (latest round) for the roles roll-up.
    const seen = new Set<string>();
    const unique = all.filter((r) => {
      const key = (r.domain || r.name).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const withRoles = unique.filter((r) => r.openRoles > 0).sort((a, b) => b.openRoles - a.openRoles);
    const sized = all.filter((r) => r.amountUsd);
    const top = sized.reduce<BandRaise | null>((best, r) => (!best || (r.amountUsd as number) > (best.amountUsd as number) ? r : best), null);

    const recent = unique.filter((r) => r.announcedOn >= day(14));

    const cov = await db.prepare(`SELECT
        (SELECT COUNT(*) FROM companies) AS tracked,
        (SELECT COUNT(DISTINCT c.id) FROM companies c JOIN raises r ON r.company_domain = c.domain WHERE ${SCOPE}) AS with_raise`)
      .first<{ tracked: number; with_raise: number }>();

    return {
      windowDays,
      quarterCount,
      monthCount,
      monthStart,
      raises: all.slice(0, 10),
      hiring: unique.filter((r) => r.openRoles > 0),
      fresh: {
        raises: recent.filter((r) => r.domain && r.amountUsd).sort((a, b) => (b.amountUsd || 0) - (a.amountUsd || 0)).slice(0, 8),
        count: recent.length, totalUsd: recent.reduce((sum, r) => sum + (r.amountUsd || 0), 0),
      },
      totalUsd: all.reduce((sum, r) => sum + (r.amountUsd || 0), 0),
      companyCount: unique.length,
      rolesTotal: withRoles.reduce((sum, r) => sum + r.openRoles, 0),
      rolesCompanies: withRoles.length,
      breakdown: withRoles.slice(0, 4).map((r) => ({ name: r.name, roles: r.openRoles })),
      top,
      coverage: { withRaise: cov?.with_raise ?? 0, tracked: cov?.tracked ?? 0 },
    };
  } catch {
    return null;
  }
}
