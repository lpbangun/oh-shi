/**
 * Past H-1B sponsorship, a dated fact about a company and not about a job.
 * Sources: US Labor Department (requests) and US immigration agency (approved
 * petitions). scripts/h1b/build_h1b.py ties each legal employer name to a web
 * domain. A company that is not in the records has "no record found", which is
 * not a "no": its records can use another name or domain.
 */
export type H1bSponsor = {
  domain: string; employer: string; requests: number; last_request: string;
  approved: number; last_approved_year: number | null;
};
export const MAX_SPONSORS = 2_000;
const PERIOD_KEY = "h1b_period";

export function readSponsors(value: unknown): H1bSponsor[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_SPONSORS) return null;
  const count = (number: unknown) => Number.isInteger(number) && Number(number) >= 0;
  const valid = (value as H1bSponsor[]).every((row) => row && typeof row.domain === "string" && row.domain.includes(".")
    && typeof row.employer === "string" && row.employer && count(row.requests) && /^20\d\d-\d\d-\d\d$/.test(row.last_request)
    && count(row.approved) && (row.approved === 0 ? row.last_approved_year === null : count(row.last_approved_year)));
  return valid ? value as H1bSponsor[] : null;
}

export async function saveSponsors(database: D1Database, run: string, rows: H1bSponsor[]) {
  await database.batch([
    database.prepare(`CREATE TABLE IF NOT EXISTS h1b_sponsors (domain TEXT PRIMARY KEY NOT NULL, employer TEXT NOT NULL,
      requests INTEGER NOT NULL, last_request TEXT NOT NULL, approved INTEGER NOT NULL, last_approved_year INTEGER, run TEXT NOT NULL)`),
    database.prepare(`INSERT OR REPLACE INTO h1b_sponsors (domain, employer, requests, last_request, approved, last_approved_year, run)
      SELECT json_extract(value, '$.domain'), json_extract(value, '$.employer'), json_extract(value, '$.requests'),
        json_extract(value, '$.last_request'), json_extract(value, '$.approved'), json_extract(value, '$.last_approved_year'), ?
      FROM json_each(?)`).bind(run, JSON.stringify(rows)),
  ]);
  return rows.length;
}

/**
 * Turns the records on, only when every row of the run arrived. Until then no
 * answer says "no record found", because a half list would make that false.
 */
export async function completeSponsors(database: D1Database, run: string, expected: number, period: string) {
  const saved = Number(await database.prepare("SELECT COUNT(*) AS total FROM h1b_sponsors WHERE run=?").bind(run).first("total"));
  if (saved !== expected) return { complete: false, saved, expected };
  await database.batch([
    database.prepare("DELETE FROM h1b_sponsors WHERE run<>?").bind(run),
    database.prepare("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"),
    database.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)").bind(PERIOD_KEY, period),
  ]);
  return { complete: true, saved, expected };
}

export function describePastH1b(row: H1bSponsor | undefined, period: string) {
  if (!row) return `no record found, ${period}`;
  if (row.approved) return `${row.approved} approved, latest in fiscal ${row.last_approved_year} (${row.employer})`;
  return `asked to sponsor, latest ${row.last_request.slice(0, 7)}; no approval found (${row.employer})`;
}

/** One line per domain, or null when the records are not loaded. */
export async function pastH1b(database: D1Database, domains: string[]): Promise<((domain: string) => string) | null> {
  try {
    const period = await database.prepare("SELECT value FROM app_meta WHERE key=?").bind(PERIOD_KEY).first<string>("value");
    if (!period) return null;
    const rows = (await database.prepare("SELECT * FROM h1b_sponsors WHERE domain IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(domains)).all<H1bSponsor>()).results;
    const byDomain = new Map(rows.map((row) => [row.domain, row]));
    return (domain) => describePastH1b(byDomain.get(domain), period);
  } catch (error) {
    if (/no such table/i.test(String(error))) return null;
    throw error;
  }
}
