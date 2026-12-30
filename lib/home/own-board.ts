/**
 * Is this job board really the company's own? Some boards belong to another company with
 * the same name, or to a recruiter. The proof: the company's web domain stands in the link
 * or in the text of at least one of its open jobs. A good board can fail this test (it only
 * never says its address), so use it to decide who we NAME, never to hide a job.
 */
const AFTER = [" ", "/", "@", "."];
const names = (column: string, domain: string) =>
  AFTER.map((mark) => `instr(' ' || lower(${column}), '${mark}' || lower(${domain})) > 0`).join(" OR ");

/** SQL condition. Put it on a short list of companies only: it reads the text of their jobs. */
export const ownBoardSql = (id: string, domain: string) => `(${domain} <> '' AND EXISTS (
  SELECT 1 FROM jobs own WHERE own.company_id = ${id} AND own.status = 'verified_open'
    AND (${names("own.canonical_url", domain)} OR ${names("COALESCE(own.description, '')", domain)})))`;
