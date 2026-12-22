/**
 * What the first ohshi.work site saw, August to December 2026.
 *
 * 1. A job on both sites takes the earlier "first seen" date, and its "opened"
 *    event moves with it. The date before is kept in history_dates for undo.
 * 2. A job that closed there and is not here comes in as closed, with its
 *    opened and closed events. Only for companies that we have; run the import
 *    again after companies are added.
 *
 * It never opens a job, never closes a job that we have, and is safe to repeat.
 */
export const HISTORY_RUN = "ohshi-work-history";
const HISTORY_NOTE = "Seen by the first ohshi.work site.";
export const MAX_HISTORY_ROWS = 500;

export type OldHistoryRow = {
  id: string; domain: string; provider: string; source_id: string; external_id: string; first_seen_at: string;
  /** Only for a job that closed on the first site. */
  closed?: {
    title: string; role_family: string; location: string; remote_status: string; employment_type: string;
    compensation: string; url: string; last_seen_at: string; source_updated_at: string | null;
    published_at: string | null; last_verified_at: string; closed_at: string; discovery_channel: string;
    parser_version: string; summary: string;
    events: Array<{ id: string; type: "job_opened" | "job_closed"; at: string }>;
  };
};

const text = (value: unknown) => typeof value === "string" && value.length > 0;
const time = (value: unknown) => typeof value === "string" && /^20\d\d-\d\d-\d\dT[\d:.]+Z$/.test(value);

export function readHistoryRows(value: unknown): OldHistoryRow[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_HISTORY_ROWS) return null;
  const valid = (value as OldHistoryRow[]).every((row) => row && [row.id, row.domain, row.provider, row.source_id, row.external_id].every(text)
    && time(row.first_seen_at)
    && (!row.closed || ([row.closed.title, row.closed.role_family, row.closed.location, row.closed.remote_status,
      row.closed.employment_type, row.closed.compensation].every(text) && /^https:\/\//.test(row.closed.url)
      && [row.closed.closed_at, row.closed.last_verified_at, row.closed.last_seen_at].every(time)
      && row.closed.events.every((event) => text(event.id) && ["job_opened", "job_closed"].includes(event.type) && time(event.at)))));
  return valid ? value as OldHistoryRow[] : null;
}

const field = (path: string) => `json_extract(old.value, '$.${path}')`;
const EARLIER_DATES = `FROM json_each(?) AS old
  CROSS JOIN companies ON companies.domain=${field("domain")}
  CROSS JOIN jobs ON jobs.company_id=companies.id AND jobs.provider=${field("provider")}
    AND jobs.external_id=${field("external_id")}
  WHERE ${field("first_seen_at")} < jobs.first_seen_at`;
const MISSING_CLOSED = `FROM json_each(?) AS old
  CROSS JOIN companies ON companies.domain=${field("domain")}
  WHERE ${field("closed")} IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.id=${field("id")} OR jobs.canonical_url=${field("closed.url")})
    AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.company_id=companies.id
      AND jobs.provider=${field("provider")} AND jobs.external_id=${field("external_id")})`;

async function ensureHistoryTable(database: D1Database) {
  await database.prepare(`CREATE TABLE IF NOT EXISTS history_dates (job_id TEXT PRIMARY KEY NOT NULL,
    first_seen_at TEXT NOT NULL, previous_first_seen_at TEXT NOT NULL)`).run();
}

/** What an import of these rows would change. Writes nothing. */
export async function countHistory(database: D1Database, rows: OldHistoryRow[]) {
  const input = JSON.stringify(rows);
  const [dates, jobs] = await database.batch<{ total: number }>([
    database.prepare(`SELECT COUNT(DISTINCT jobs.id) AS total ${EARLIER_DATES}`).bind(input),
    database.prepare(`SELECT COUNT(*) AS total ${MISSING_CLOSED}`).bind(input),
  ]);
  return { dates: dates.results[0].total, jobs: jobs.results[0].total };
}

export async function importHistory(database: D1Database, rows: OldHistoryRow[]) {
  await ensureHistoryTable(database);
  const input = JSON.stringify(rows);
  // One batch is one transaction: a failure leaves no half-moved dates.
  const [dates, , , , jobs, events] = await database.batch([
    database.prepare(`INSERT OR IGNORE INTO history_dates (job_id, first_seen_at, previous_first_seen_at)
      SELECT jobs.id, MIN(${field("first_seen_at")}), jobs.first_seen_at ${EARLIER_DATES} GROUP BY jobs.id`).bind(input),
    database.prepare(`UPDATE changes SET occurred_at=history_dates.first_seen_at FROM history_dates
      WHERE changes.entity_id=history_dates.job_id AND changes.change_type='job_opened'
        AND changes.occurred_at=history_dates.previous_first_seen_at`),
    database.prepare(`UPDATE job_observations SET first_seen_at=history_dates.first_seen_at FROM history_dates
      WHERE job_observations.job_id=history_dates.job_id
        AND job_observations.first_seen_at=history_dates.previous_first_seen_at`),
    database.prepare(`UPDATE jobs SET first_seen_at=history_dates.first_seen_at FROM history_dates
      WHERE jobs.id=history_dates.job_id AND jobs.first_seen_at=history_dates.previous_first_seen_at`),
    database.prepare(`INSERT OR IGNORE INTO jobs (id, company_id, external_id, provider, source_id, title,
        role_family, location, remote_status, employment_type, compensation, canonical_url, source, status,
        first_seen_at, last_seen_at, source_updated_at, published_at, last_verified_at, closed_at, raw_url,
        discovery_channel, evidence_url, parser_version, snapshot_run_id, summary)
      SELECT ${field("id")}, companies.id, ${field("external_id")}, ${field("provider")}, ${field("source_id")},
        ${field("closed.title")}, ${field("closed.role_family")}, ${field("closed.location")},
        ${field("closed.remote_status")}, ${field("closed.employment_type")}, ${field("closed.compensation")},
        ${field("closed.url")}, ${field("provider")}, 'verified_closed', ${field("first_seen_at")},
        ${field("closed.last_seen_at")}, ${field("closed.source_updated_at")}, ${field("closed.published_at")},
        ${field("closed.last_verified_at")}, ${field("closed.closed_at")}, ${field("closed.url")},
        ${field("closed.discovery_channel")}, ${field("closed.url")}, ${field("closed.parser_version")},
        '${HISTORY_RUN}', ${field("closed.summary")} ${MISSING_CLOSED}`).bind(input),
    database.prepare(`INSERT OR IGNORE INTO changes (id, entity_type, entity_id, change_type, title, description, occurred_at, source_url)
      SELECT json_extract(event.value, '$.id'), 'job', jobs.id, json_extract(event.value, '$.type'),
        jobs.title || CASE json_extract(event.value, '$.type') WHEN 'job_opened' THEN ' opened' ELSE ' closed' END,
        '${HISTORY_NOTE}', json_extract(event.value, '$.at'), jobs.canonical_url
      FROM json_each(?) AS old CROSS JOIN jobs ON jobs.id=${field("id")} AND jobs.snapshot_run_id='${HISTORY_RUN}'
      CROSS JOIN json_each(old.value, '$.closed.events') AS event`).bind(input),
  ]);
  return { dates: dates.meta.changes, jobs: jobs.meta.changes, events: events.meta.changes };
}

/** Takes the import back. A job that opened again after the import stays. */
export async function undoHistory(database: D1Database) {
  await ensureHistoryTable(database);
  const result = await database.batch([
    database.prepare(`UPDATE changes SET occurred_at=history_dates.previous_first_seen_at FROM history_dates
      WHERE changes.entity_id=history_dates.job_id AND changes.change_type='job_opened'
        AND changes.occurred_at=history_dates.first_seen_at`),
    database.prepare(`UPDATE job_observations SET first_seen_at=history_dates.previous_first_seen_at FROM history_dates
      WHERE job_observations.job_id=history_dates.job_id AND job_observations.first_seen_at=history_dates.first_seen_at`),
    database.prepare(`UPDATE jobs SET first_seen_at=history_dates.previous_first_seen_at FROM history_dates
      WHERE jobs.id=history_dates.job_id AND jobs.first_seen_at=history_dates.first_seen_at`),
    database.prepare("DELETE FROM history_dates"),
    database.prepare(`DELETE FROM changes WHERE description='${HISTORY_NOTE}'
      AND entity_id IN (SELECT id FROM jobs WHERE snapshot_run_id='${HISTORY_RUN}')`),
    database.prepare(`DELETE FROM jobs WHERE snapshot_run_id='${HISTORY_RUN}' AND status='verified_closed'`),
  ]);
  return { dates: result[2].meta.changes, events: result[4].meta.changes, jobs: result[5].meta.changes };
}
