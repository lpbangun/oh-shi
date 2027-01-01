/**
 * Read-side views the scheduled runner pulls before each job, paged so each
 * Worker request stays small. Raw facts only; all tracker math runs in the
 * runner so it is free of Worker CPU limits.
 */
import { ensureRadarSchema } from "./store";

export const CONTEXT_PAGE_LIMIT = 2000;

export async function contextCompanies(db: D1Database, offset: number, limit: number) {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT c.id, c.name, c.domain, c.description, c.industry, c.sector, c.stage,
      c.latest_funding_label AS latestFundingLabel, c.latest_funding_date AS latestFundingDate,
      c.careers_url AS careersUrl, c.open_job_count AS openJobCount,
      p.x_handle AS xHandle, p.linkedin_url AS linkedinUrl, p.checked_at AS profileCheckedAt,
      (SELECT MAX(s.last_successful_at) FROM company_sources s WHERE s.company_id = c.id) AS boardReadAt
    FROM companies c LEFT JOIN company_profiles p ON p.company_domain = c.domain
    ORDER BY c.id LIMIT ? OFFSET ?`).bind(limit, offset).all();
  return rows.results;
}

export async function contextJobs(db: D1Database, offset: number, limit: number) {
  const rows = await db.prepare(`SELECT j.id, c.domain AS companyDomain, j.title, j.role_family AS roleFamily,
      j.status, j.first_seen_at AS firstSeenAt, j.published_at AS publishedAt, j.closed_at AS closedAt, j.canonical_url AS url, j.location, substr(j.summary, 1, 220) AS summary
    FROM jobs j JOIN companies c ON c.id = j.company_id
    ORDER BY j.id LIMIT ? OFFSET ?`).bind(limit, offset).all();
  return rows.results;
}

/** Frozen next-role forecasts of the last 100 days that are old enough for the first check (7 days). */
export async function contextNextRoleForecasts(db: D1Database, offset: number, limit: number) {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT company_domain AS companyDomain, frozen_at AS frozenAt, model_version AS modelVersion, roles_json AS rolesJson
    FROM next_role_forecasts WHERE frozen_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days') AND frozen_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-100 days')
    ORDER BY frozen_week, company_domain, model_version LIMIT ? OFFSET ?`).bind(limit, offset).all<{ companyDomain: string; frozenAt: string; modelVersion: string; rolesJson: string }>();
  return rows.results.map(({ rolesJson, ...row }) => ({ ...row, roles: JSON.parse(rolesJson) }));
}

/** Open/close history per posting, for repost detection (same posting reopened). */
export async function contextJobEvents(db: D1Database, offset: number, limit: number) {
  const rows = await db.prepare(`SELECT entity_id AS jobId, change_type AS changeType, occurred_at AS occurredAt
    FROM changes WHERE entity_type = 'job' AND change_type IN ('job_opened','job_closed')
      AND occurred_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-200 days')
    ORDER BY id LIMIT ? OFFSET ?`).bind(limit, offset).all();
  return rows.results;
}

export async function contextRaises(db: D1Database, offset: number, limit: number) {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT id, company_name AS companyName, company_domain AS companyDomain,
      round_type AS roundType, round_inferred AS roundInferred, announced_on AS announcedOn, industry,
      confirm_status AS confirmStatus, amount_usd AS amountUsd, source_url AS sourceUrl, source_kind AS sourceKind,
      region, country, confidence, evidence_json AS evidenceJson
    FROM raises WHERE announced_on >= date('now', '-730 days')
    ORDER BY id LIMIT ? OFFSET ?`).bind(limit, offset).all();
  return rows.results;
}

/** Funding news of the last 100 days on tracked companies, with its source. The Raises page reads another table. */
export async function contextCompanyRaises(db: D1Database, offset: number, limit: number) {
  const rows = await db.prepare(`SELECT c.name AS companyName, c.domain AS companyDomain, changes.title,
      substr(changes.occurred_at, 1, 10) AS announcedOn, changes.source_url AS sourceUrl
    FROM changes JOIN companies c ON c.id = changes.entity_id
    WHERE changes.occurred_at >= date('now', '-100 days') AND changes.entity_type = 'company' AND changes.change_type = 'funding_announced'
    ORDER BY changes.id LIMIT ? OFFSET ?`).bind(limit, offset).all();
  return rows.results;
}

export async function contextHeadcount(db: D1Database, offset: number, limit: number) {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT company_domain AS companyDomain, observed_on AS observedOn,
      employee_count AS employeeCount FROM headcount_snapshots
    ORDER BY company_domain, observed_on LIMIT ? OFFSET ?`).bind(limit, offset).all();
  return rows.results;
}

export async function contextLinkedInDomains(db: D1Database) {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT company_domain AS companyDomain, MAX(last_seen_at) AS lastSeenAt
    FROM linkedin_postings GROUP BY company_domain`).all();
  return rows.results;
}

/** Full LinkedIn posting history, for repost detection and the ghost tracker. */
export async function contextLinkedInPostings(db: D1Database, offset: number, limit: number) {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT job_id AS jobId, company_domain AS companyDomain, title, location, posted_on AS postedOn,
      url, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt, reposted,
      (SELECT COUNT(*) FROM linkedin_posting_dates d WHERE d.job_id = linkedin_postings.job_id) AS datesSeen
    FROM linkedin_postings ORDER BY job_id LIMIT ? OFFSET ?`).bind(limit, offset).all();
  return rows.results;
}
