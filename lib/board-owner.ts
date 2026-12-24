import { sourceKey, type AtsProvider } from "./source-registry";

/** The domain of another company that already tracks this board, if any. */
export async function boardOwnedByOtherCompany(database: D1Database, domain: string, detection: { provider: AtsProvider; boardId: string }) {
  const row = await database.prepare(`SELECT companies.domain AS domain FROM company_sources
    JOIN companies ON companies.id=company_sources.company_id
    WHERE company_sources.id=? AND lower(companies.domain)<>? LIMIT 1`)
    .bind(sourceKey(detection.provider, detection.boardId), domain.toLowerCase())
    .first<{ domain: string }>();
  return row?.domain || null;
}
