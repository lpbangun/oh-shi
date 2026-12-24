/** Companies with open roles, for the list on the home page. */
import { cache } from "react";
import { ensureDatabase } from "../data";
import { singleRoleSql } from "../posting-kind";
import { stageWithYear } from "../stage-label";
import { listCompanyRows } from "./companies";
import type { CompanyRow } from "./companies-table";
import { homeCopy } from "./home-copy";

export type CompanyListRow = { slug: string; name: string; domain: string; stage: string; open: number; fresh: number; /** The plain stage, for the filter. */ round: string; /** Empty when no source states it. */ sector: string; raisedOn: string | null };

type Row = { slug: string; name: string; domain: string | null; stage: string | null; label: string | null; funded: string | null; open: number; fresh: number };

const facts = (row: CompanyRow | undefined) => ({ round: row?.stage || "", sector: !row || row.sector === "Other" ? "" : row.sector, raisedOn: row?.raisedOn || null });

/** Most new roles in the last 7 days first, then most open roles. */
export const getCompanyList = cache((db: D1Database) => homeCopy(db, "companies", () => readCompanyList(db)));

async function readCompanyList(db: D1Database, limit = 2000): Promise<CompanyListRow[]> {
  await ensureDatabase();
  const now = new Date();
  const known = new Map((await listCompanyRows()).map((row) => [row.slug, row]));
  const { results } = await db.prepare(`SELECT c.slug, c.name, c.domain, c.stage, c.latest_funding_label AS label, c.latest_funding_date AS funded,
      COUNT(*) AS open, SUM(CASE WHEN jobs.published_at >= ?1 AND jobs.published_at <= ?2 THEN 1 ELSE 0 END) AS fresh
    FROM jobs JOIN companies c ON c.id = jobs.company_id WHERE jobs.status = 'verified_open' AND ${singleRoleSql()}
    GROUP BY jobs.company_id ORDER BY fresh DESC, open DESC, c.name LIMIT ?3`)
    .bind(new Date(now.getTime() - 7 * 86_400_000).toISOString(), now.toISOString(), limit).all<Row>();
  return results.map((row) => ({
    slug: row.slug, name: row.name, domain: row.domain || "", open: row.open, fresh: row.fresh, ...facts(known.get(row.slug)),
    stage: stageWithYear({ stage: row.stage || "", latestFundingLabel: row.label || "", latestFundingDate: row.funded }),
  }));
}
