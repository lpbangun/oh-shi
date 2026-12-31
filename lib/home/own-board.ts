/**
 * Is this job board really the company's own? Some boards belong to another company with
 * the same name, or to a recruiter. The proof: the company's web domain stands in the link
 * or in the text of at least one of its open jobs. A good board can fail this test (it only
 * never says its address), so use it to decide who we NAME, never to hide a job.
 */
const AFTER = [" ", "/", "@", "."];
const names = (column: string, domain: string) =>
  AFTER.map((mark) => `instr(' ' || lower(${column}), '${mark}' || lower(${domain})) > 0`).join(" OR ");

/** SQL condition. It reads the text of at most 20 jobs of each company, so give it a short list of companies. */
export const ownBoardSql = (id: string, domain: string) => `(${domain} <> '' AND EXISTS (
  SELECT 1 FROM (SELECT canonical_url, description FROM jobs WHERE company_id = ${id} AND status = 'verified_open' LIMIT 20) own
  WHERE ${names("own.canonical_url", domain)} OR ${names("COALESCE(own.description, '')", domain)}))`;

/** Boards that never give the web domain, but whose job texts we read and found right, with the reason and the date. */
export const READ_AND_RIGHT = [
  "noxmetals.com", // 30 Dec 2026: "About Nox Metals", metal supply in Michigan
  "simplyinsured.com", // 30 Dec 2026: "At SimplyInsured", health insurance for small companies
  "vyncacare.com", // 30 Dec 2026: "At Vynca", care for people with complex needs
  "bebravehealth.com", // 30 Dec 2026: "At Brave Health", mental health care by video
  "cesiumastro.com", // 30 Dec 2026: "At CesiumAstro", communication systems for space
  "getmaintainx.com", // 30 Dec 2026: "MaintainX", maintenance software, a company of Autodesk
  "legora.com", // 30 Dec 2026: "Legora", software for legal work
];

/**
 * Companies that "What to Look Out For" does not name and does not count. When a company
 * reports a mistake, add its web domain here first, and check it after that.
 */
export const TAKEN_OUT = [
  "getclera.com", // 30 Dec 2026: a recruiter, the jobs belong to other companies
];
