import { YC_SOURCE_KIND } from "./startup-directory";
import { ycPagesAreRead } from "./yc-jobs";

// Step 3a/3b: companies that show no open jobs because their known board is
// empty or wrong, while their Y Combinator company page lists jobs. For each
// such company with a YC slug in the domain registry and no YC source yet,
// add the YC jobs page as an extra board. It is checked on the next run like
// any new board; the normal refresh decides what is open. Kept free of the
// Worker runtime import so it can be tested on local D1.

export const FALLBACK_SOURCES_PER_RUN = 20;

export type FallbackAdded = { companyId: string; sourceId: string; slug: string };

export async function addYcFallbackSources(
  database: D1Database,
  now: string,
  limit = FALLBACK_SOURCES_PER_RUN
): Promise<FallbackAdded[]> {
  if (!ycPagesAreRead()) return [];
  const rows = await database.prepare(`SELECT c.id AS companyId,
      MIN(e.source_id) AS evidenceId
    FROM companies c
    JOIN startup_domain_evidence e
      ON e.canonical_domain = LOWER(c.domain) AND e.source_kind = ?
    WHERE NOT EXISTS (
        SELECT 1 FROM jobs j WHERE j.company_id = c.id AND j.status = 'verified_open'
      )
      AND NOT EXISTS (
        SELECT 1 FROM company_sources s WHERE s.company_id = c.id AND s.provider = 'yc'
      )
    GROUP BY c.id
    ORDER BY c.id
    LIMIT ?`).bind(YC_SOURCE_KIND, limit).all<{ companyId: string; evidenceId: string }>();
  const added: FallbackAdded[] = [];
  for (const row of rows.results) {
    const slug = row.evidenceId.replace(/^yc:/, "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) continue;
    const sourceId = `yc:${slug}`;
    const result = await database.prepare(`INSERT INTO company_sources (
        id, company_id, provider, board_id, careers_url, enabled, discovery_status,
        first_discovered_at, review_notes
      ) VALUES (?, ?, 'yc', ?, ?, 1, 'active', ?, ?)
      ON CONFLICT DO NOTHING`).bind(
        sourceId, row.companyId, slug,
        `https://www.ycombinator.com/companies/${slug}/jobs`, now,
        "added by board fallback: company had no open jobs on its known board"
      ).run();
    if (result.meta?.changes) added.push({ companyId: row.companyId, sourceId, slug });
  }
  return added;
}
