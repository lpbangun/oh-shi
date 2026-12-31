import type { CompanyFundingRecord } from "./radar/funding-stage";
import { BOOTSTRAPPED_STAGE } from "./bootstrapped";

/** A company that raised is no longer "Bootstrapped", also when nobody stated the round. */
const STAGE_BEFORE = `CASE WHEN stage='${BOOTSTRAPPED_STAGE}' THEN 'Not published' ELSE stage END`;

/**
 * Latest raise and stage found by the funding-stage job. A dated round replaces
 * an older or undated one; an undated one only fills a company with no date.
 * The change row keeps the source link. Scores follow at the next board check.
 */
export async function persistCompanyFunding(database: D1Database, records: CompanyFundingRecord[]) {
  let updated = 0;
  for (let index = 0; index < records.length; index += 25) {
    const group = records.slice(index, index + 25);
    const results = await database.batch(group.map((record) => database.prepare(`UPDATE companies SET
        latest_funding_label=?1, latest_funding_date=?2, stage=COALESCE(?3, ${STAGE_BEFORE}), funding_mode='Venture-backed'
        WHERE id=?4 AND (latest_funding_date IS NULL OR latest_funding_date < ?2)`)
      .bind(record.label, record.announcedOn, record.stage, record.companyId)));
    updated += results.reduce((total, result) => total + Number(result.meta.changes || 0), 0);
    const dated = group.filter((record, offset) => record.announcedOn && Number(results[offset].meta.changes || 0) > 0);
    if (!dated.length) continue;
    await database.batch(dated.map((record) => database.prepare(`INSERT OR IGNORE INTO changes (
        id, entity_type, entity_id, change_type, title, description, occurred_at, source_url
      ) VALUES (?, 'company', ?, 'funding_announced', ?, ?, ?, ?)`)
      .bind(`funding_${record.companyId.replace(/^company_/, "")}_${record.announcedOn}`, record.companyId, record.title,
        "Latest raise found by search; see the source.", `${record.announcedOn}T00:00:00.000Z`, record.sourceUrl)));
  }
  return updated;
}
