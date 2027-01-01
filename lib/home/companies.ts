import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { ensureRadarSchema } from "@/lib/radar/store";
import { isPublicSource } from "@/lib/people/links";
import { ONLY_A_POST } from "@/lib/raise-jobs";
import { roundLabel } from "@/lib/raises-view";
import { lastGood } from "./last-good";
import { amountFromLabel, countJobs, NEW_DAYS, type CompanyRow } from "./companies-table";

type StoredCompany = { id: string; slug: string; name: string; domain: string; sector: string; stage: string; label: string; date: string | null };
type StoredRaise = { domain: string; roundType: string; inferred: number; amountUsd: number | null; announcedOn: string; postLinks: string | null };

async function readCompanyRows(now = new Date()): Promise<CompanyRow[]> {
  await ensureDatabase();
  await ensureRadarSchema(env.DB);
  const [companies, jobs, raises] = await Promise.all([
    env.DB.prepare(`SELECT id, slug, name, domain, sector, stage, latest_funding_label AS label, latest_funding_date AS date FROM companies`)
      .all<StoredCompany>(),
    env.DB.prepare(`SELECT company_id AS companyId, substr(NULLIF(published_at, ''), 1, 10) AS day, COUNT(*) AS n
      FROM jobs WHERE status='verified_open' AND COALESCE(posting_kind, 'role')='role' GROUP BY company_id, day`).all<{ companyId: string; day: string | null; n: number }>(),
    env.DB.prepare(`SELECT company_domain AS domain, round_type AS roundType, round_inferred AS inferred, amount_usd AS amountUsd,
      announced_on AS announcedOn, CASE WHEN source_kind='x' THEN evidence_json END AS postLinks FROM raises r WHERE company_domain IS NOT NULL AND NOT ${ONLY_A_POST} ORDER BY announced_on ASC`).all<StoredRaise>(),
  ]);
  const days = new Map<string, Array<{ day: string | null; n: number }>>();
  for (const { companyId, day, n } of jobs.results) {
    const list = days.get(companyId);
    if (list) list.push({ day, n: Number(n) });
    else days.set(companyId, [{ day, n: Number(n) }]);
  }
  // Oldest first, so the newest raise of each company stays in the map. A raise that only a post states does not count.
  const latest = new Map(raises.results.filter(({ postLinks }) => postLinks === null || (JSON.parse(postLinks) as string[]).some(isPublicSource)).map((raise) => [raise.domain, raise]));
  const since = new Date(now.valueOf() - NEW_DAYS * 86_400_000).toISOString().slice(0, 10);
  return companies.results.map((company) => {
    const found = latest.get(company.domain);
    // Same rule as the company page: a round estimated from its amount never replaces a stated one.
    const raise = found && !(found.inferred && company.date) ? found : null;
    const published = /^not published$/i.test(company.stage.trim()) ? "" : company.stage.trim();
    const stated = raise && !raise.inferred && raise.roundType !== "unknown" ? roundLabel(raise.roundType) : "";
    return {
      slug: company.slug,
      name: company.name,
      domain: company.domain,
      sector: company.sector,
      stage: published || stated,
      amountUsd: raise ? raise.amountUsd : amountFromLabel(company.label),
      raisedOn: (raise ? raise.announcedOn : company.date)?.slice(0, 10) || null,
      ...countJobs(days.get(company.id) || [], since),
    };
  });
}

/** Every company we follow, with its open jobs and latest raise; up to 5 minutes old. */
export const listCompanyRows = lastGood(() => readCompanyRows(), 5 * 60_000);
