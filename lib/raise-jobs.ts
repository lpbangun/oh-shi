/** Open jobs of the companies that raised, for the raises list. */
import { singleRoleSql } from "./posting-kind";

/** How many open jobs the company has, and the newest three. */
export type OpenJobs = { count: number; newest: Array<{ id: string; title: string; location: string | null }> };

/**
 * A match on the domain only: about 1 in 10 matches by name is a different company.
 * CROSS JOIN keeps the order: the company of the raise, then its jobs. The plus sign keeps SQLite off the
 * indexes that start with the status: with one of them, each company read every open job.
 */
export const HAS_JOBS = `EXISTS (SELECT 1 FROM companies c CROSS JOIN jobs j ON j.company_id = c.id
    WHERE c.domain = r.company_domain AND +j.status = 'verified_open' AND ${singleRoleSql("j")})`;

/**
 * A filing has an amount but no round name, so we guess the round. When we know the stage of the company,
 * the guess is not shown: a small extra raise of a Series D company is not a "Series A".
 */
export const WRONG_GUESS = `(r.round_inferred = 1 AND EXISTS (SELECT 1 FROM companies g WHERE g.domain = r.company_domain
    AND (g.stage LIKE 'Series %' OR g.stage IN ('Pre-seed', 'Seed', 'Growth'))))`;

/** Sites where anyone can post. A post there can tell us about a raise, but it does not prove it. */
const POST_SITES = ["instagram.com", "facebook.com", "tiktok.com", "threads.net", "threads.com", "reddit.com", "youtube.com", "x.com", "twitter.com", "linkedin.com"];
export const onPostSite = (link: string) => URL.canParse(link) && POST_SITES.some((site) => `.${new URL(link).hostname}`.endsWith(`.${site}`));
const IS_POST = `(${POST_SITES.map((site) => `e.value LIKE 'https://${site}/%' OR e.value LIKE 'https://%.${site}/%'`).join(" OR ")})`;

/**
 * A raise "r" that only a social post states, and that no check confirmed. We keep the row, so that a real
 * source can prove it later, but we show it nowhere and count it in no total.
 */
export const ONLY_A_POST = `(COALESCE(r.confirm_status, '') <> 'confirmed'
  AND EXISTS (SELECT 1 FROM json_each(r.evidence_json) e WHERE ${IS_POST})
  AND NOT EXISTS (SELECT 1 FROM json_each(r.evidence_json) e WHERE NOT ${IS_POST}))`;

/** The same rule for a record that is already read. */
export function isOnlyAPost(raise: { confirmStatus?: string | null; evidenceJson?: string | null }) {
  if (raise.confirmStatus === "confirmed" || !raise.evidenceJson) return false;
  const links = JSON.parse(raise.evidenceJson) as string[];
  return links.length > 0 && links.every(onPostSite);
}

export async function addOpenJobs<T extends { companyDomain: string | null }>(db: D1Database, raises: T[]): Promise<Array<T & { jobs: OpenJobs }>> {
  const none = raises.map((raise) => ({ ...raise, jobs: { count: 0, newest: [] } }));
  const domains = [...new Set(raises.map((raise) => raise.companyDomain).filter((domain): domain is string => Boolean(domain)))];
  // D1 takes 100 values in one query. The long list of the home page does not show job titles.
  if (!domains.length || domains.length > 90) return none;
  const { results } = await db.prepare(`SELECT * FROM (SELECT c.domain, j.id, j.title, j.location,
      ROW_NUMBER() OVER (PARTITION BY c.domain ORDER BY COALESCE(j.published_at, j.first_seen_at) DESC, j.id) AS place,
      COUNT(*) OVER (PARTITION BY c.domain) AS total
    FROM companies c CROSS JOIN jobs j ON j.company_id = c.id
    WHERE c.domain IN (${domains.map(() => "?").join(",")}) AND +j.status = 'verified_open' AND ${singleRoleSql("j")}) WHERE place <= 3 ORDER BY place`)
    .bind(...domains).all<{ domain: string; id: string; title: string; location: string | null; total: number }>();
  const byDomain = Map.groupBy(results, (row) => row.domain);
  return raises.map((raise) => {
    const rows = byDomain.get(raise.companyDomain || "") || [];
    return { ...raise, jobs: { count: Number(rows[0]?.total || 0), newest: rows.map(({ id, title, location }) => ({ id, title, location })) } };
  });
}
