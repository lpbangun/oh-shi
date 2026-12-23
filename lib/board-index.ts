/**
 * Pure rules for the job-board index source (board names listed by the Common
 * Crawl URL index). OH SHI lists startups, but a list of every Ashby and
 * Greenhouse board also holds large and public companies, government,
 * schools, hospitals, non-profits and staffing agencies. These rules sort a
 * board into one class from what the board and the company site say.
 */

export type BoardClass =
  | "startup"
  | "public_company"
  | "large"
  | "gov_edu_health_nonprofit"
  | "agency"
  | "old"
  | "no_us_jobs"
  | "no_website";

export type BoardFacts = {
  name: string;
  domain: string | null;
  northAmericaJobs: number;
  /** Year the company started, when a free source (Wikidata) gives one. */
  foundedYear?: number | null;
  /** The domain belongs to a listed (public) company in a free source. */
  listedCompany?: boolean;
  /** The domain is in a startup source we already trust (YC directory, a raise). */
  knownStartup?: boolean;
};

/** More open North America roles than this is a large employer, not a startup. */
export const LARGE_COMPANY_JOBS = 250;
/** Companies founded before this year are not startups for OH SHI. */
export const OLDEST_STARTUP_YEAR = 2008;

const GOV_EDU_TLD = /\.(?:gov|edu|mil|org|k12\.[a-z]{2}\.us)$/i;
const GOV_EDU_NAME = /\b(?:county|city of|state of|department|university|college|school|academy|hospital|health system|medical center|clinic|church|ministr(?:y|ies)|foundation|association|society|institute|museum|library|council|authority|district|nonprofit|non-profit)\b/i;
const AGENCY_NAME = /\b(?:staffing|recruit(?:ing|ment|ers)?|talent (?:partners|solutions|group)|search partners|executive search|placement|employment agency|temp(?:orary)? (?:services|staffing)|outsourcing|consulting group|consultants|llp|law (?:firm|group|offices?)|attorneys|accounting|cpas?|marketing agency|acceleration partners|roofing|solar installers?)\b/i;

export function classifyBoard(facts: BoardFacts): BoardClass {
  if (facts.northAmericaJobs <= 0) return "no_us_jobs";
  if (!facts.domain) return "no_website";
  if (facts.knownStartup) return "startup";
  if (facts.listedCompany) return "public_company";
  if (GOV_EDU_TLD.test(facts.domain) || GOV_EDU_NAME.test(facts.name)) return "gov_edu_health_nonprofit";
  if (AGENCY_NAME.test(facts.name)) return "agency";
  if (facts.foundedYear && facts.foundedYear < OLDEST_STARTUP_YEAR) return "old";
  if (facts.northAmericaJobs > LARGE_COMPANY_JOBS) return "large";
  return "startup";
}

/** Registry evidence for one board; discovery reads the slug from sourceId and live-checks it. */
export function boardIndexEvidence(input: { name: string; domain: string; provider: string; boardId: string; careersUrl: string; observedAt: string }) {
  return {
    companyName: input.name.slice(0, 200),
    websiteUrl: `https://${input.domain}/`,
    sourceId: `board-index:${input.provider}:${input.boardId}`.slice(0, 200),
    sourceKind: "board-index",
    sourceClassification: "public_ats_board",
    evidenceUrl: input.careersUrl,
    permissionStatus: "permitted",
    sourceTermsUrl: input.careersUrl,
    observedAt: input.observedAt,
    activityState: "unknown",
    reviewStatus: "pending",
  };
}
