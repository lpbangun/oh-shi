/**
 * A quiet raise: we know it only from an SEC filing, and the company has open jobs.
 * It says what OUR data has. A news story can still exist, so no text may say "nobody knows".
 */
import { HAS_JOBS } from "./raise-jobs";

/** Raises of this size almost always have a news story, also when we did not find it. */
export const QUIET_MAX_USD = 50_000_000;
/** A story about a raise can come long before or after its filing. */
const NEAR_DAYS = 180;

/**
 * SQL for a row "r" of raises. The cheap tests come first; the search for open jobs is last.
 * 1. The only sources are SEC addresses. The bare home page of a company is proof of the website, not a story.
 * 2. No news of a raise of the same company (domain or name) in the same half year.
 * 3. No named round from the funding-stage job in the same half year. "$4M funding round" is a copy of the filing.
 */
export const QUIET_RAISE = `(r.source_kind = 'form_d' AND COALESCE(r.amount_usd, 0) < ${QUIET_MAX_USD}
  AND NOT EXISTS (SELECT 1 FROM json_each(r.evidence_json) e WHERE e.value NOT LIKE 'https://www.sec.gov/%'
    AND instr(rtrim(substr(e.value, instr(e.value, '//') + 2), '/'), '/') > 0)
  AND NOT EXISTS (SELECT 1 FROM raises o WHERE (o.company_key = r.company_key OR o.name_key = r.name_key)
    AND o.source_kind <> 'form_d' AND ABS(julianday(o.announced_on) - julianday(r.announced_on)) <= ${NEAR_DAYS})
  AND NOT EXISTS (SELECT 1 FROM companies k WHERE k.domain = r.company_domain
    AND ABS(julianday(k.latest_funding_date) - julianday(r.announced_on)) <= ${NEAR_DAYS}
    AND k.latest_funding_label NOT LIKE '% funding round')
  AND ${HAS_JOBS})`;
