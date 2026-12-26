/**
 * The result of the daily "raised -> does the company show open jobs?" check, one row a raise,
 * with its time. It separates "checked, no open jobs" from "not checked yet".
 */

/** drizzle/0034_raise_checks.sql must contain exactly this statement. */
export const RAISE_CHECKS_SCHEMA = `CREATE TABLE IF NOT EXISTS raise_checks (
  raise_id TEXT PRIMARY KEY,
  first_checked_at TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 1,
  outcome TEXT NOT NULL,
  domain TEXT,
  website_url TEXT,
  careers_url TEXT,
  jobs INTEGER NOT NULL DEFAULT 0,
  detail TEXT
)`;

export const CHECK_OUTCOMES = [
  "open_jobs",          // a job board or careers page with US or Canada jobs, sent to the site
  "no_open_jobs",       // the board or careers page was read and lists no job
  "no_us_jobs",         // jobs, but none in the US or Canada
  "jobs_not_readable",  // the careers page shows roles, but not enough facts to publish them (often no place)
  "no_careers_page",    // the website was read and has no page for jobs
  "no_website",         // no website with proof yet
  "over_job_limit",     // jobs found, held back by the site's open job limit
  "check_failed",       // the search or the website did not answer; the next run tries again
] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];
export type RaiseCheck = {
  raiseId: string; checkedAt: string; outcome: CheckOutcome; domain: string | null; websiteUrl: string | null;
  careersUrl: string | null; jobs: number; detail: string | null;
};
export type StoredCheck = RaiseCheck & { firstCheckedAt: string; tries: number };
/** What the public list shows. For a company on the site, the time is the last read of its job board. */
export type PublicCheck = { checked_at: string; outcome: CheckOutcome };

export const MAX_CHECKS = 100;
const missingTable = (error: unknown) => /no such (?:table|column)/i.test(String(error));

/** Returns the clean record, or the name of the first bad field. */
export function validateCheck(value: unknown): RaiseCheck | string {
  const item = (value || {}) as Record<string, unknown>;
  const raiseId = typeof item.raiseId === "string" ? item.raiseId.trim() : "";
  if (!raiseId || raiseId.length > 200) return "raiseId";
  const time = Date.parse(String(item.checkedAt || ""));
  if (!Number.isFinite(time)) return "checkedAt";
  if (!CHECK_OUTCOMES.includes(item.outcome as CheckOutcome)) return "outcome";
  const text = (raw: unknown, max: number) => (typeof raw === "string" && raw.trim() ? raw.trim().slice(0, max) : null);
  const https = (raw: unknown) => { try { return typeof raw === "string" && new URL(raw).protocol === "https:" ? raw.slice(0, 2_000) : null; } catch { return null; } };
  const jobs = Number(item.jobs);
  return {
    raiseId, checkedAt: new Date(time).toISOString(), outcome: item.outcome as CheckOutcome, domain: text(item.domain, 253),
    websiteUrl: https(item.websiteUrl), careersUrl: https(item.careersUrl), jobs: Number.isInteger(jobs) && jobs > 0 ? jobs : 0, detail: text(item.detail, 300),
  };
}

export async function saveRaiseChecks(db: D1Database, checks: RaiseCheck[]) {
  if (!checks.length) return;
  const statement = db.prepare(`INSERT INTO raise_checks (raise_id, first_checked_at, checked_at, tries, outcome, domain, website_url, careers_url, jobs, detail)
    VALUES (?1, ?2, ?2, 1, ?3, ?4, ?5, ?6, ?7, ?8)
    ON CONFLICT(raise_id) DO UPDATE SET checked_at = excluded.checked_at, tries = raise_checks.tries + 1, outcome = excluded.outcome,
      domain = excluded.domain, website_url = excluded.website_url, careers_url = excluded.careers_url, jobs = excluded.jobs, detail = excluded.detail
    WHERE excluded.checked_at > raise_checks.checked_at`);
  await db.batch([db.prepare(RAISE_CHECKS_SCHEMA), ...checks.map((check) =>
    statement.bind(check.raiseId, check.checkedAt, check.outcome, check.domain, check.websiteUrl, check.careersUrl, check.jobs, check.detail))]);
}

/** Every stored check, for the runner. Without the table there are none. */
export async function contextRaiseChecks(db: D1Database, offset: number, limit: number): Promise<StoredCheck[]> {
  try {
    return (await db.prepare(`SELECT raise_id AS raiseId, first_checked_at AS firstCheckedAt, checked_at AS checkedAt, tries, outcome,
      domain, website_url AS websiteUrl, careers_url AS careersUrl, jobs, detail FROM raise_checks ORDER BY raise_id LIMIT ? OFFSET ?`)
      .bind(limit, offset).all<StoredCheck>()).results;
  } catch (error) {
    if (missingTable(error)) return [];
    throw error;
  }
}

/** Adds the last check to each raise, or null when we did not check it yet. */
export async function addChecks<T extends { id: string | undefined; company_domain: string | null }>(db: D1Database, raises: T[]): Promise<Array<T & { check: PublicCheck | null }>> {
  const saved = new Map<string, PublicCheck>();
  const onSite = new Map<string, PublicCheck>();
  try {
    for (let at = 0; at < raises.length; at += 90) {
      const group = raises.slice(at, at + 90);
      const marks = (count: number) => Array.from({ length: count }, () => "?").join(",");
      const domains = [...new Set(group.map((raise) => raise.company_domain).filter((domain): domain is string => Boolean(domain)))];
      // The board of a company on the site is read several times a day, so that time is the newer one.
      if (domains.length) {
        const { results } = await db.prepare(`SELECT c.domain, c.open_job_count AS jobs,
            (SELECT MAX(s.last_successful_at) FROM company_sources s WHERE s.company_id = c.id) AS readAt
          FROM companies c WHERE c.domain IN (${marks(domains.length)})`).bind(...domains).all<{ domain: string; jobs: number | null; readAt: string | null }>();
        for (const row of results) if (row.readAt) onSite.set(row.domain, { checked_at: row.readAt, outcome: Number(row.jobs) > 0 ? "open_jobs" : "no_open_jobs" });
      }
      const { results } = await db.prepare(`SELECT raise_id AS id, checked_at, outcome FROM raise_checks WHERE raise_id IN (${marks(group.length)})`)
        .bind(...group.map((raise) => raise.id ?? "")).all<PublicCheck & { id: string }>();
      for (const { id, checked_at, outcome } of results) saved.set(id, { checked_at, outcome });
    }
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
  return raises.map((raise) => ({ ...raise, check: (raise.company_domain && onSite.get(raise.company_domain)) || saved.get(raise.id ?? "") || null }));
}
