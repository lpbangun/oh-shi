/** Companies with open roles, for the list on the home page. */
import { cache } from "react";
import { ensureDatabase } from "../data";
import { stageWithYear } from "../stage-label";

export type CompanyListRow = { slug: string; name: string; domain: string; stage: string; open: number; fresh: number };

type Row = { slug: string; name: string; domain: string | null; stage: string | null; label: string | null; funded: string | null; open: number; fresh: number };

/** Most new roles in the last 7 days first, then most open roles. */
export const getCompanyList = cache(async (db: D1Database, limit = 60): Promise<CompanyListRow[]> => {
  await ensureDatabase();
  const now = new Date();
  const { results } = await db.prepare(`SELECT c.slug, c.name, c.domain, c.stage, c.latest_funding_label AS label, c.latest_funding_date AS funded,
      COUNT(*) AS open, SUM(CASE WHEN jobs.published_at >= ?1 AND jobs.published_at <= ?2 THEN 1 ELSE 0 END) AS fresh
    FROM jobs JOIN companies c ON c.id = jobs.company_id WHERE jobs.status = 'verified_open'
    GROUP BY jobs.company_id ORDER BY fresh DESC, open DESC, c.name LIMIT ?3`)
    .bind(new Date(now.getTime() - 7 * 86_400_000).toISOString(), now.toISOString(), limit).all<Row>();
  return results.map((row) => ({
    slug: row.slug, name: row.name, domain: row.domain || "", open: row.open, fresh: row.fresh,
    stage: stageWithYear({ stage: row.stage || "", latestFundingLabel: row.label || "", latestFundingDate: row.funded }),
  }));
});
