/**
 * Is this job board really the company's own? Some boards belong to another company with
 * the same name, or to a recruiter. The proof: the company's web domain stands in the link
 * or in the text of at least one of its open jobs. A good board can fail this test (it only
 * never says its address), so use it to decide who we NAME, never to hide a job.
 */
const AFTER = [" ", "/", "@", "."];
const names = (column: string, domain: string) =>
  AFTER.map((mark) => `instr(' ' || lower(${column}), '${mark}' || lower(${domain})) > 0`).join(" OR ");

/** A board that we did not read in the last two days can have changed, so we do not name its company. */
export const RECENT_READ = "strftime('%Y-%m-%dT%H:%M', 'now', '-2 days')";

/** SQL condition. Put it on a short list of companies only: it reads the text of their jobs. */
export const ownBoardSql = (id: string, domain: string) => `(${domain} <> '' AND EXISTS (
  SELECT 1 FROM jobs own WHERE own.company_id = ${id} AND own.status = 'verified_open' AND own.last_verified_at >= ${RECENT_READ}
    AND (${names("own.canonical_url", domain)} OR ${names("COALESCE(own.description, '')", domain)})))`;

/** Boards that never give the web domain, but whose job texts we read and found right, with the reason and the date. */
export const READ_AND_RIGHT = [
  "noxmetals-com", // 30 Dec 2026: "About Nox Metals", metal supply in Michigan
  "simplyinsured-com", // 30 Dec 2026: "At SimplyInsured", health insurance for small companies
  "vyncacare-com", // 30 Dec 2026: "At Vynca", care for people with complex needs
];
