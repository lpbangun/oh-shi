/**
 * Links from the first ohshi.work site. Its jobs had other ids for the same
 * postings, so each old id is kept with the employer's own posting number.
 */
export type OldJobLink = {
  old_id: string; provider: string; source_id: string; external_id: string;
  title: string; company_name: string; company_domain: string; url: string;
};
const FIELDS = ["old_id", "provider", "source_id", "external_id", "title", "company_name", "company_domain", "url"] as const;
export const MAX_OLD_LINKS = 500;

export type OldJob = {
  /** The same posting on this site, when we list it. */
  jobId: string | null;
  title: string;
  companyName: string;
  companySlug: string | null;
  url: string;
};

export async function findOldJob(database: D1Database, oldId: string): Promise<OldJob | null> {
  const old = await database.prepare("SELECT * FROM old_job_links WHERE old_id=?").bind(oldId).first<OldJobLink>()
    .catch((error) => {
      if (/no such table/i.test(String(error))) return null; // The import did not run yet.
      throw error;
    });
  if (!old) return null;
  const [job, company] = await Promise.all([
    // The board can have another name here, but the posting number stays the
    // same. Both parts use an index, so that one link does not read all jobs.
    database.prepare(`SELECT id FROM (
        SELECT id, status FROM jobs WHERE provider=?1 AND source_id=?2 AND external_id=?3
        UNION SELECT jobs.id, jobs.status FROM companies JOIN jobs ON jobs.company_id=companies.id
          WHERE companies.domain=?4 AND jobs.provider=?1 AND jobs.external_id=?3)
      ORDER BY status='verified_open' DESC, id LIMIT 1`)
      .bind(old.provider, old.source_id, old.external_id, old.company_domain).first<{ id: string }>(),
    database.prepare("SELECT slug FROM companies WHERE domain=? LIMIT 1").bind(old.company_domain).first<{ slug: string }>(),
  ]);
  return {
    jobId: job?.id ?? null, title: old.title, companyName: old.company_name,
    companySlug: company?.slug ?? null, url: old.url,
  };
}

/** Returns the clean rows, or null when any row is malformed. */
export function readOldLinks(value: unknown): OldJobLink[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_OLD_LINKS) return null;
  const valid = value.every((row) => row && FIELDS.every((field) => typeof row[field] === "string" && row[field] && row[field].length <= 1_000)
    && /^https:\/\//.test(row.url));
  return valid ? value as OldJobLink[] : null;
}

export async function saveOldLinks(database: D1Database, links: OldJobLink[]) {
  // A database that is already in use does not run the full setup again.
  await database.prepare(`CREATE TABLE IF NOT EXISTS old_job_links (old_id TEXT PRIMARY KEY NOT NULL,
    ${FIELDS.slice(1).map((field) => `${field} TEXT NOT NULL`).join(", ")})`).run();
  // One JSON value per call, because D1 takes at most 100 bound values.
  await database.prepare(`INSERT OR REPLACE INTO old_job_links (${FIELDS.join(", ")})
    SELECT ${FIELDS.map((field) => `json_extract(value, '$.${field}')`).join(", ")} FROM json_each(?)`)
    .bind(JSON.stringify(links)).run();
  return links.length;
}
