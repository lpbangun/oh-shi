import {
  COUNTRY_FILTERS,
  countryFromName,
  normalizeRoleFamily,
  ROLE_FAMILIES,
  type CountryFilter,
} from "./job-normalization";
import {
  EMPLOYMENT_TYPES,
  normalizeEmploymentType,
  parseNaturalLanguageJobSearch,
  type EmploymentType,
} from "./natural-language-job-search";
import { matchSql, normalizedSql, parseQueryMatch, rankSql, wordIndexQuery } from "./job-query-match";
import { PAY_UNKNOWN } from "./pay-range";
import { MOST_YEARS, START_YEARS, yearsThatFit } from "./my-years";

export const JOB_SORTS = [
  "signal", "newest_match", "posted", "title", "title_desc", "company", "company_desc", "sector",
  "dept", "loc", "comp_low", "comp_high", "recent", "oldest", "listed", "listed_oldest", "posted_oldest",
] as const;

export const VISA_FILTERS = ["offered", "limited", "not_offered", "not_stated"] as const;
export const POSTING_KIND_FILTERS = ["role", "open_application", "role_pool", "pitch", "on_call", "any"] as const;
const ASKS_OTHER_KIND = /\b(?:freelanc\w*|1099|per[- ]diem|prn|on[- ]call|commission|talent (?:pool|community|network)|(?:general|open) application|future (?:openings?|opportunit\w+))\b/i;
export type PostingKindFilter = (typeof POSTING_KIND_FILTERS)[number];
export type VisaFilter = (typeof VISA_FILTERS)[number];
const MAX_EXCLUDED_COMPANIES = 200;
/** "raised money recently". Most raises become public some weeks after they close. */
export const RECENT_RAISE_DAYS = 180;

export type JobSort = (typeof JOB_SORTS)[number];

export type JobSearchInput = {
  q: string | null;
  status: "verified_open" | "verified_closed" | "all";
  company: string | null;
  sector: string | null;
  roleFamily: string | null;
  location: string | null;
  country: CountryFilter | null;
  remoteStatus: string | null;
  /** Only jobs whose posting states pay. */
  hasPay: boolean;
  employmentType: EmploymentType | null;
  /** The second type of "part-time or contract". */
  orEmploymentType?: EmploymentType | null;
  provider: string | null;
  investor: string | null;
  /** First seen by OH SHI. */
  newSince: string | null;
  /** Posted by the employer. Jobs without a posting date do not match. */
  postedSince: string | null;
  /** True when the caller named no period and the default one was used. */
  usedDefaultPeriod: boolean;
  stage: string | null;
  /** What the posting says about visa sponsorship. */
  visa: VisaFilter | null;
  /** Drops only postings that refuse sponsorship; "not stated" stays. */
  hideNoSponsorship: boolean;
  /** Drops only postings for US citizens or US persons; "not stated" stays. */
  hideUsPersonsOnly: boolean;
  /** Drops postings that ask for more years; "not stated" stays. */
  maxYears: number | null;
  /** Years of experience the person has, 0 to 10; 10 means 10 or more. */
  myYears: number | null;
  /** Also keeps jobs that state no pay or no years when a range asks for them. */
  includeUnstated: boolean;
  /** Names, slugs or domains that the caller does not want to see. */
  excludeCompanies: string[];
  /**
   * Only this kind of posting (lib/posting-kind.ts). "pitch" = open
   * applications and role pools together. Unset = every kind.
   */
  postingKind?: PostingKindFilter | null;
  /** Set by the server only: search inside these job ids. */
  jobIds?: string[];
  /** Set by the server only: only jobs that fit all rules but miss a stated range. */
  unstatedOnly?: "any" | "pay";
  /** Lowest yearly pay in thousands. Jobs that state no pay do not match. */
  minPay?: number | null;
  /** Highest yearly pay in thousands. Jobs that state no pay do not match. */
  maxPay?: number | null;
  /** Leaves out senior titles and postings that ask for more than 2 years. */
  entryLevel?: boolean;
  /** Where the words of q must be. Default "all": also the work field, the place and the industry. */
  wordsIn?: "all" | "title" | "title_and_company";
  /** Only companies whose latest raise that we know of is on or after this day. */
  raisedSince?: string | null;
  /** What the company does, from the sentence. Used to rank, not to filter. */
  topic?: string | null;
  /** The sentence without its filters, in the person's own words. */
  wish?: string | null;
  /** The place was read from "in ..." but is not a listed place, so it can be wrong. */
  guessedLocation?: boolean;
  /** The company was read from "at ...", so it can be wrong. */
  guessedCompany?: boolean;
  /** The work field was read from a word such as "sales". */
  familyFromWords?: boolean;
  /** Title words used to rank; also set when they became a role family. */
  rankText: string | null;
  /** What q was understood to mean, for the caller to check. */
  interpretation: string | null;
  warnings: string[];
  sort: JobSort;
  limit: number;
  offset: number;
};

export class JobSearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobSearchError";
  }
}

/** A long sentence has about 200 characters. */
export const MAX_TEXT = 500;
const MAX_COMPANY_NAME = 100;
/** Deeper pages are not real use, and each one costs a new search. */
const MAX_OFFSET = 100_000;

function one(params: URLSearchParams, name: string) {
  const values = params.getAll(name);
  if (values.length > 1) throw new JobSearchError(`Parameter "${name}" may appear only once.`);
  const text = values[0]?.replace(/[\s\u0000-\u001f]+/g, " ").trim() || null;
  if (text && text.length > MAX_TEXT) throw new JobSearchError(`Parameter "${name}" takes at most ${MAX_TEXT} characters.`);
  return text;
}

function boundedInteger(
  params: URLSearchParams,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number
) {
  const raw = one(params, name);
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw)) throw new JobSearchError(`${name} must be an integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new JobSearchError(`${name} must be between ${minimum} and ${maximum}.`);
  }
  return value;
}

/** min_pay is in thousands, but agents also send 150000. No job pays $1,000K a year, so that is dollars. */
const inThousands = (pay: number) => (pay >= 1000 ? Math.round(pay / 1000) : pay) || null;

export const JOB_SEARCH_PARAMETERS = new Set([
  "q", "status", "company", "sector", "role_family", "location", "country",
  "remote_status", "has_pay", "employment_type", "provider", "investor", "new_since", "posted_since", "posted_within_days", "stage", "sort",
  "visa", "hide_no_sponsorship", "hide_us_persons_only", "max_years", "my_years", "include_unstated", "min_pay", "max_pay", "entry_level", "exclude_companies", "posting_kind",
  "limit", "offset", "page", "cursor", "include_closed", "view",
]);

const VISA_PHRASE = /\s*\b(?:(?:and|with|that|who|which|jobs?)\s+)*(?:(?:offer(?:s|ing)?|provid(?:es?|ing))\s+)?(?:(?:visa|h-?1-?b) sponsorship|sponsor(?:s|ing)? (?:a )?(?:visas?|h-?1-?b))(?:\s+(?:offered|available|provided))?\b/i;

function countryFromCountryPhrase(value: string | null | undefined) {
  // "CA" alone is California to most people, so only the full name counts.
  if (/^ca$/i.test((value || "").trim())) return null;
  return countryFromName((value || "").trim().replace(/^the\s+/i, ""));
}

/** Boards write "New York, NY" and "San Francisco", so short names must become those. */
function placeName(value: string | null) {
  if (value && /^(?:nyc|new york city|ny)$/i.test(value)) return "New York";
  if (value && /^(?:sf|san fran|sf bay area)$/i.test(value)) return "San Francisco";
  return value;
}

export function parseJobSearch(
  params: URLSearchParams,
  options: { defaultLimit?: number; allowPage?: boolean; allowOffset?: boolean; defaultPostedDays?: number; defaultSort?: JobSort } = {}
): JobSearchInput {
  const statusRaw = one(params, "status");
  const includeClosedRaw = one(params, "include_closed");
  if (
    params.has("include_closed") &&
    !["true", "false"].includes(includeClosedRaw || "")
  ) {
    throw new JobSearchError("include_closed must be true or false.");
  }
  const includeClosed = includeClosedRaw === "true";
  // "with visa sponsorship" is a rule about the posting, not a job title.
  const askedQuery = one(params, "q");
  const rawQuery = askedQuery?.replace(VISA_PHRASE, " ").trim() || null;
  const visaInQuery = Boolean(askedQuery && VISA_PHRASE.test(askedQuery));
  const natural = rawQuery ? parseNaturalLanguageJobSearch(rawQuery) : null;
  const status = statusRaw !== null
    ? statusRaw
    : includeClosedRaw !== null
      ? includeClosed ? "all" : "verified_open"
      : natural?.filters.status || "verified_open";
  if (!["verified_open", "verified_closed", "all"].includes(status)) {
    throw new JobSearchError("status must be verified_open, verified_closed, or all.");
  }
  const sortRaw = one(params, "sort") || options.defaultSort || "signal";
  if (!(JOB_SORTS as readonly string[]).includes(sortRaw)) {
    throw new JobSearchError(`sort must be one of: ${JOB_SORTS.join(", ")}.`);
  }
  const limit = boundedInteger(params, "limit", options.defaultLimit || 50, 1, 100);
  const page = options.allowPage ? boundedInteger(params, "page", 1, 1, Math.floor(MAX_OFFSET / limit)) : 1;
  const cursor = one(params, "cursor");
  if (cursor && (params.has("offset") || params.has("page"))) {
    throw new JobSearchError("Use cursor, offset, or page; do not combine pagination modes.");
  }
  let cursorOffset = 0;
  if (cursor) {
    const match = /^v2\.jobs\.(\d+)$/.exec(cursor);
    if (!match) throw new JobSearchError("Invalid cursor for jobs.");
    cursorOffset = Number(match[1]);
    if (!Number.isSafeInteger(cursorOffset) || cursorOffset > MAX_OFFSET) {
      throw new JobSearchError("Invalid cursor for jobs.");
    }
  }
  const explicitOffset = options.allowOffset ? boundedInteger(params, "offset", 0, 0, MAX_OFFSET) : 0;
  const since = (name: string) => {
    const value = one(params, name);
    if (value === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) || !Number.isFinite(Date.parse(value))) {
      throw new JobSearchError(`${name} must be an ISO-8601 date or timestamp.`);
    }
    return new Date(Date.parse(value)).toISOString();
  };
  const newSince = since("new_since");
  const newSinceAsked = newSince || natural?.filters.new_since || null;
  if (params.has("posted_since") && params.has("posted_within_days")) {
    throw new JobSearchError("Use posted_since or posted_within_days, not both.");
  }
  const days = params.has("posted_within_days") ? boundedInteger(params, "posted_within_days", 0, 0, 3650) : null;
  const daysAgo = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString();
  const postedAsked = since("posted_since") || (days ? daysAgo(days) : null) ||
    (days === null ? natural?.filters.posted_since : null) || null;
  const usedDefaultPeriod = Boolean(options.defaultPostedDays) && days === null && !postedAsked && !newSinceAsked;
  const postedSince = usedDefaultPeriod ? daysAgo(options.defaultPostedDays!) : postedAsked;
  const roleFamilyRaw = one(params, "role_family") || natural?.filters.role_family;
  const roleFamily = roleFamilyRaw ? normalizeRoleFamily(roleFamilyRaw) : null;
  if (roleFamilyRaw && !roleFamily) {
    throw new JobSearchError(
      `role_family must be one of: ${ROLE_FAMILIES.join(", ")}.`
    );
  }
  const employmentTypeRaw = one(params, "employment_type") || natural?.filters.employment_type;
  const employmentType = employmentTypeRaw ? normalizeEmploymentType(employmentTypeRaw) : null;
  if (employmentTypeRaw && !employmentType) {
    throw new JobSearchError(
      `employment_type must be one of: ${EMPLOYMENT_TYPES.join(", ")}.`
    );
  }
  const locationAsked = one(params, "location");
  const countryRaw = one(params, "country");
  if (countryRaw && !(COUNTRY_FILTERS as readonly string[]).includes(countryRaw)) {
    throw new JobSearchError(`country must be one of: ${COUNTRY_FILTERS.join(", ")}.`);
  }
  // "engineer in Canada" means the country, so it must also find "Toronto".
  const naturalCountry = countryFromCountryPhrase(natural?.filters.location) || natural?.filters.country || null;
  const naturalLocation = countryFromCountryPhrase(natural?.filters.location) ? null : natural?.filters.location;
  const naturalQ = natural?.filters.q || null;
  const flag = (name: string) => {
    const value = one(params, name);
    if (params.has(name) && !["true", "false"].includes(value || "")) {
      throw new JobSearchError(`${name} must be true or false.`);
    }
    return value === "true";
  };
  const hasPay = flag("has_pay");
  const visaRaw = one(params, "visa");
  if (visaRaw && !(VISA_FILTERS as readonly string[]).includes(visaRaw)) {
    throw new JobSearchError(`visa must be one of: ${VISA_FILTERS.join(", ")}.`);
  }
  const visa = (visaRaw as VisaFilter | null) || (visaInQuery ? "offered" : null);
  const postingKindRaw = one(params, "posting_kind");
  if (postingKindRaw && !(POSTING_KIND_FILTERS as readonly string[]).includes(postingKindRaw)) {
    throw new JobSearchError(`posting_kind must be one of: ${POSTING_KIND_FILTERS.join(", ")}.`);
  }
  const excluded = params.getAll("exclude_companies").join(",");
  if (excluded.length > MAX_EXCLUDED_COMPANIES * MAX_COMPANY_NAME) throw new JobSearchError("exclude_companies is too long.");
  const excludeCompanies = [...new Set(excluded.split(/[,;\n]/).map((name) => name.replace(/\s+/g, " ").trim()).filter(Boolean))];
  if (excludeCompanies.some((name) => name.length > MAX_COMPANY_NAME)) {
    throw new JobSearchError(`A name in exclude_companies takes at most ${MAX_COMPANY_NAME} characters.`);
  }
  if (excludeCompanies.length > MAX_EXCLUDED_COMPANIES) {
    throw new JobSearchError(`exclude_companies takes at most ${MAX_EXCLUDED_COMPANIES} companies.`);
  }
  const hasMinPay = params.has("min_pay");
  const hasMaxPay = params.has("max_pay");
  const minPayParam = hasMinPay ? inThousands(boundedInteger(params, "min_pay", 0, 0, 10_000_000)) : null;
  const maxPayParam = hasMaxPay ? inThousands(boundedInteger(params, "max_pay", 0, 0, 10_000_000)) : null;
  if (hasMinPay && hasMaxPay && minPayParam !== null && maxPayParam !== null && minPayParam > maxPayParam) {
    throw new JobSearchError("min_pay must not be greater than max_pay.");
  }
  let minPay = hasMinPay ? minPayParam : natural?.filters.min_pay ?? null;
  let maxPay = hasMaxPay ? maxPayParam : natural?.filters.max_pay ?? null;
  if (minPay !== null && maxPay !== null && minPay > maxPay) {
    if (hasMinPay && !hasMaxPay) maxPay = null;
    else if (hasMaxPay && !hasMinPay) minPay = null;
  }
  const hasMyYears = params.has("my_years");
  const hasMaxYears = params.has("max_years");
  if (hasMyYears && hasMaxYears) throw new JobSearchError("Use my_years or max_years, not both.");
  const myYearsParam = hasMyYears ? boundedInteger(params, "my_years", 0, 0, MOST_YEARS) : null;
  const maxYearsParam = hasMaxYears ? boundedInteger(params, "max_years", 0, 0, 50) : null;
  // An explicit year limit replaces the years read from the words, so the two never mix.
  const myYears = hasMyYears || hasMaxYears ? myYearsParam : natural?.filters.my_years ?? null;
  const maxYears = hasMyYears || hasMaxYears ? maxYearsParam : natural?.filters.max_years ?? null;
  const includeUnstated = flag("include_unstated");
  return {
    q: naturalQ,
    status: status as JobSearchInput["status"],
    company: one(params, "company") || natural?.filters.company || null,
    sector: one(params, "sector"),
    roleFamily,
    location: placeName(locationAsked || naturalLocation || null),
    country: (countryRaw as CountryFilter | null) || naturalCountry,
    remoteStatus: one(params, "remote_status") || natural?.filters.remote_status || null,
    hasPay,
    employmentType,
    orEmploymentType: params.has("employment_type") ? null : natural?.filters.or_employment_type || null,
    provider: one(params, "provider"),
    investor: one(params, "investor"),
    newSince: newSinceAsked,
    postedSince,
    usedDefaultPeriod,
    stage: one(params, "stage") || natural?.filters.stage || null,
    visa,
    hideNoSponsorship: flag("hide_no_sponsorship"),
    hideUsPersonsOnly: flag("hide_us_persons_only"),
    maxYears,
    myYears,
    includeUnstated,
    minPay,
    maxPay,
    entryLevel: params.has("entry_level") ? flag("entry_level") : natural?.filters.entry_level || false,
    topic: natural?.topic || null,
    wish: natural?.wish || null,
    raisedSince: natural?.filters.raised_recently ? daysAgo(RECENT_RAISE_DAYS).slice(0, 10) : null,
    guessedCompany: !params.has("company") && Boolean(natural?.filters.company),
    familyFromWords: !params.has("role_family") && Boolean(natural?.filters.role_family),
    guessedLocation: !locationAsked && Boolean(naturalLocation) && Boolean(natural?.guessedLocation),
    excludeCompanies,
    // Only real jobs, unless the question itself asks for the rest. History and closed jobs keep every kind.
    postingKind: (postingKindRaw as PostingKindFilter | null) || (status === "verified_open" && !ASKS_OTHER_KIND.test(params.getAll("q").join(" ")) ? "role" : "any"),
    rankText: natural?.rankText || null,
    interpretation: natural?.interpretation || null,
    warnings: [
      ...(natural?.warnings || []),
      ...(visa === "offered"
        ? ["Few postings state visa sponsorship, so visa=offered hides most jobs. Use hide_no_sponsorship=true to drop only the postings that refuse it."]
        : []),
    ],
    sort: sortRaw as JobSort,
    limit,
    offset: cursorOffset || explicitOffset || (page - 1) * limit,
  };
}

/**
 * Yearly pay in thousands, read from the stored label ("$180K–$250K",
 * "$38–$41/hr", "CA$120K–CA$150K", "$25 - $35 / hourly"). NULL when unknown.
 * Used only to sort, so Canadian dollars use a fixed rough rate.
 */
function annualPaySql(end: "low" | "high") {
  const pay = "replace(replace(jobs.compensation, 'CA$', '$'), ' - $', '–$')";
  const figure = end === "low" ? `substr(${pay}, 2)`
    : `CASE WHEN instr(${pay}, '–$') > 0 THEN substr(${pay}, instr(${pay}, '–$') + 2) ELSE substr(${pay}, 2) END`;
  // Without a unit, a small figure ("$900 once", "$105 - $120") is not a yearly pay.
  const known = `(jobs.compensation GLOB '*[0-9]K*' OR jobs.compensation GLOB '*[0-9][0-9],[0-9][0-9][0-9]*'
    OR jobs.compensation LIKE '%/hr%' OR jobs.compensation LIKE '%hourly%' OR jobs.compensation LIKE '%/day%'
    OR jobs.compensation LIKE '%/wk%' OR jobs.compensation LIKE '%/mo%')`;
  return `(CASE WHEN (jobs.compensation LIKE '$%' OR jobs.compensation LIKE 'CA$%') AND ${known} THEN
    CAST(${figure} AS REAL)
    * CASE WHEN jobs.compensation LIKE '%/hr%' OR jobs.compensation LIKE '%hourly%' THEN 2.08
      WHEN jobs.compensation LIKE '%/day%' THEN 0.26 WHEN jobs.compensation LIKE '%/wk%' THEN 52
      WHEN jobs.compensation LIKE '%/mo%' THEN 12 ELSE 1 END
    * CASE WHEN jobs.compensation LIKE 'CA$%' THEN 0.72 ELSE 1 END END)`;
}

/** Every jobs column that a search filters or sorts on. Add a new one here and in a new index name. */
export const JOBS_SEARCH_INDEX_NAME = "jobs_search_v2_idx";
export const JOBS_SEARCH_INDEX = `CREATE INDEX IF NOT EXISTS jobs_search_v2_idx ON jobs(status, published_at, id,
  company_id, title, role_family, location, remote_status, employment_type, compensation, first_seen_at,
  last_verified_at, provider, source, visa_sponsorship, work_eligibility, min_years, requirements_version,
  posting_kind)`;

/** The same columns, found by the id of the job: for a search that has a list of ids already. */
export const JOBS_BY_ID_INDEX_NAME = "jobs_by_id_idx";
export const JOBS_BY_ID_INDEX = JOBS_SEARCH_INDEX.replace("jobs_search_v2_idx ON jobs(status, published_at, id,", "jobs_by_id_idx ON jobs(id, status, published_at,");

/** A job of more than a year ago stays in the list, but after the others. No date is not proof of age. */
const YEAR_OLD_LAST = "COALESCE(jobs.published_at < date('now', '-1 year'), 0)";

const ORDER_BY: Record<JobSort, string> = {
  signal: `ROW_NUMBER() OVER (
    PARTITION BY jobs.company_id
    ORDER BY jobs.first_seen_at DESC, jobs.id ASC
  ) ASC, companies.hiring_score DESC, companies.name COLLATE NOCASE ASC, jobs.id ASC`,
  newest_match: "jobs.published_at IS NULL, jobs.published_at DESC, jobs.id ASC",
  posted: "jobs.published_at IS NULL, jobs.published_at DESC, jobs.id ASC",
  posted_oldest: "jobs.published_at IS NULL, jobs.published_at ASC, jobs.id ASC",
  title: "jobs.title COLLATE NOCASE ASC, jobs.id ASC",
  title_desc: "jobs.title COLLATE NOCASE DESC, jobs.id ASC",
  company: "companies.name COLLATE NOCASE ASC, jobs.title COLLATE NOCASE ASC, jobs.id ASC",
  company_desc: "companies.name COLLATE NOCASE DESC, jobs.title COLLATE NOCASE ASC, jobs.id ASC",
  sector: "companies.sector COLLATE NOCASE ASC, jobs.title COLLATE NOCASE ASC, jobs.id ASC",
  dept: "jobs.role_family COLLATE NOCASE ASC, jobs.title COLLATE NOCASE ASC, jobs.id ASC",
  loc: "jobs.location COLLATE NOCASE ASC, jobs.title COLLATE NOCASE ASC, jobs.id ASC",
  comp_low: `${annualPaySql("low")} IS NULL, ${annualPaySql("low")} ASC, jobs.id ASC`,
  comp_high: `${annualPaySql("high")} IS NULL, ${annualPaySql("high")} DESC, jobs.id ASC`,
  recent: "jobs.last_verified_at DESC, jobs.id ASC",
  oldest: "jobs.last_verified_at ASC, jobs.id ASC",
  listed: "jobs.first_seen_at DESC, jobs.id ASC",
  listed_oldest: "jobs.first_seen_at ASC, jobs.id ASC",
};

const SEARCH_TEXT = `jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry`;

/**
 * The words of every job, so that a search does not read all jobs to find a word.
 * The database keeps it equal to the jobs by itself (triggers), whatever code writes them.
 * It only gives candidates: the exact comparison (matchSql) still decides.
 */
const ADD_WORDS = `INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, ${SEARCH_TEXT}
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id`;
const changed = (columns: string[]) => columns.map((column) => `OLD.${column} IS NOT NEW.${column}`).join(" OR ");
const JOB_COLUMNS = ["title", "company_id", "role_family", "location", "employment_type"];
const COMPANY_COLUMNS = ["name", "sector", "industry"];
/** Each part fills one share of the jobs, so that no statement runs for long. It can run again: it adds only what is missing. */
const FILL_PARTS = 10;
export const JOB_WORDS_SQL = [
  "CREATE VIRTUAL TABLE IF NOT EXISTS job_words USING fts5(job_id UNINDEXED, words, tokenize='unicode61')",
  `CREATE TRIGGER IF NOT EXISTS job_words_new_job AFTER INSERT ON jobs BEGIN
  ${ADD_WORDS} WHERE jobs.rowid = NEW.rowid; END`,
  `CREATE TRIGGER IF NOT EXISTS job_words_changed_job AFTER UPDATE OF ${JOB_COLUMNS.join(", ")} ON jobs WHEN ${changed(JOB_COLUMNS)} BEGIN
  DELETE FROM job_words WHERE rowid = OLD.rowid;
  ${ADD_WORDS} WHERE jobs.rowid = NEW.rowid; END`,
  `CREATE TRIGGER IF NOT EXISTS job_words_deleted_job AFTER DELETE ON jobs BEGIN
  DELETE FROM job_words WHERE rowid = OLD.rowid; END`,
  `CREATE TRIGGER IF NOT EXISTS job_words_new_company AFTER INSERT ON companies BEGIN
  DELETE FROM job_words WHERE rowid IN (SELECT rowid FROM jobs WHERE company_id = NEW.id);
  ${ADD_WORDS} WHERE jobs.company_id = NEW.id; END`,
  `CREATE TRIGGER IF NOT EXISTS job_words_changed_company AFTER UPDATE OF ${COMPANY_COLUMNS.join(", ")} ON companies WHEN ${changed(COMPANY_COLUMNS)} BEGIN
  DELETE FROM job_words WHERE rowid IN (SELECT rowid FROM jobs WHERE company_id = NEW.id);
  ${ADD_WORDS} WHERE jobs.company_id = NEW.id; END`,
  ...Array.from({ length: FILL_PARTS }, (_, part) =>
    `${ADD_WORDS} WHERE jobs.rowid % ${FILL_PARTS} = ${part} AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid)`),
];

const TEXT_FOR = { all: SEARCH_TEXT, title: "jobs.title", title_and_company: "jobs.title || ' ' || companies.name" } as const;

/** What an early startup is on this site: Seed and Series A. */
const EARLY_STAGES = ["seed", "series a"];
/** Titles that already lead people or a field, so not for the first years of work. */
export const SENIOR_TITLE_WORDS = ["senior", "sr", "staff", "principal", "director", "head", "vp", "vice president", "chief", "lead", "manager", "founding"];
const NO_SENIOR_TITLE = `NOT EXISTS (SELECT 1 FROM (SELECT ${normalizedSql("jobs.title")} AS words LIMIT 1) WHERE ${SENIOR_TITLE_WORDS
  .map((word) => `instr(words, ' ${word} ') > 0`).join(" OR ")})`;
const ENTRY_LEVEL_YEARS = 2;

const companyKey = (value: string) => value.toLowerCase()
  .replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")
  .replace(/[,\s]+(?:inc|llc|ltd|corp|corporation)\.?$/, "").replace(/[^\p{L}\p{N}]/gu, "");

/** Finds the companies the caller named, and says which names match none. */
export function resolveExcludedCompanies(
  names: string[],
  companies: ReadonlyArray<{ id: string; name: string; slug: string; domain: string }>
) {
  const ids = new Set<string>();
  const unknown: string[] = [];
  const byKey = new Map<string, string[]>();
  for (const company of names.length ? companies : []) {
    for (const key of new Set([company.id, company.name, company.slug, company.domain].map(companyKey))) {
      if (key) byKey.set(key, [...(byKey.get(key) || []), company.id]);
    }
  }
  for (const name of names) {
    const found = byKey.get(companyKey(name)) || [];
    if (!found.length) unknown.push(name);
    for (const id of found) ids.add(id);
  }
  return { ids: [...ids], unknown };
}

/**
 * `countryLocations` holds the stored location texts that match input.country.
 * SQL cannot read a country out of free text, so searchJobs works them out first.
 * `placeLocations` does the same for a listed place (lib/places.ts); null means
 * that input.location is other text, which is matched as written.
 */
export function buildJobSearchSql(
  input: JobSearchInput,
  columns: string,
  countryLocations: string[] = [],
  excludedCompanyIds: string[] = [],
  placeLocations: string[] | null = null,
  /** True when the database has job_words and jobs_by_id_idx: the live one has, small test databases do not. */
  hasWordIndex = false
) {
  const where: string[] = [];
  const bindings: unknown[] = [];
  let byId = false;
  const equalInsensitive = (column: string, value: string | null) => {
    if (!value) return;
    where.push(`LOWER(${column}) = LOWER(?)`);
    bindings.push(value);
  };
  if (input.status !== "all") {
    where.push("jobs.status = ?");
    bindings.push(input.status);
  } else {
    // Leaves out jobs that were withdrawn because they belong to another company.
    where.push("jobs.status IN ('verified_open', 'verified_closed')");
  }
  if (input.q) {
    const alternatives = parseQueryMatch(input.q);
    // With a date, few jobs are read anyway, and a common word would give more candidates than that.
    if (hasWordIndex && alternatives.length && !input.postedSince && !input.jobIds) {
      byId = true;
      where.push("jobs.id IN (SELECT job_id FROM job_words WHERE job_words MATCH ?)");
      bindings.push(wordIndexQuery(alternatives));
    }
    if (alternatives.length) where.push(matchSql(TEXT_FOR[input.wordsIn || "all"], alternatives));
  }
  if (input.company) {
    where.push("(LOWER(companies.id)=LOWER(?) OR LOWER(companies.slug)=LOWER(?) OR LOWER(companies.name)=LOWER(?))");
    bindings.push(input.company, input.company, input.company);
  }
  equalInsensitive("companies.sector", input.sector);
  equalInsensitive("jobs.role_family", input.roleFamily);
  if (input.location && placeLocations) {
    where.push("jobs.location IN (SELECT value FROM json_each(?))");
    bindings.push(JSON.stringify(placeLocations));
  } else if (input.location) {
    // instr, because D1 refuses LIKE patterns longer than 50 bytes.
    where.push("instr(LOWER(jobs.location), LOWER(?)) > 0");
    bindings.push(input.location);
  }
  if (input.country) {
    where.push("jobs.location IN (SELECT value FROM json_each(?))");
    bindings.push(JSON.stringify(countryLocations));
  }
  if (input.remoteStatus && /^on-?site$/i.test(input.remoteStatus.trim())) {
    // "On-site" also matches postings tagged "On-site (inferred)".
    where.push("LOWER(jobs.remote_status) LIKE 'on-site%'");
  } else {
    equalInsensitive("jobs.remote_status", input.remoteStatus);
  }
  if (input.hasPay) {
    where.push("jobs.compensation NOT IN (?, '')");
    bindings.push(PAY_UNKNOWN);
  }
  const types = [input.employmentType, input.orEmploymentType].filter((type) => type != null);
  if (types.length) {
    // Boards say "Intern", "FullTime" or nothing, so the title counts too.
    const title = `(' ' || ${normalizedSql("jobs.title")} || ' ')`;
    where.push(`(${types.map((type) => {
      if (type === "Internship") return `LOWER(jobs.employment_type) LIKE 'intern%' OR instr(${title}, ' intern ') > 0 OR instr(${title}, ' internship ') > 0`;
      bindings.push(type);
      const inTitle = type === "Part time" ? ` OR instr(${title}, ' part time ') > 0` : type === "Contract" ? " OR LOWER(jobs.title) LIKE '%(contract%'" : "";
      return "LOWER(REPLACE(REPLACE(REPLACE(jobs.employment_type, '-', ''), ' ', ''), '_', '')) = " +
        `LOWER(REPLACE(REPLACE(REPLACE(?, '-', ''), ' ', ''), '_', ''))${inTitle}`;
    }).join(" OR ")})`);
  }
  if (input.provider) {
    where.push("LOWER(COALESCE(jobs.provider, jobs.source)) = LOWER(?)");
    bindings.push(input.provider);
  }
  if (input.investor) {
    where.push(`EXISTS (SELECT 1 FROM company_investors ci
      JOIN investor_sources i ON i.id=ci.investor_source_id
      WHERE ci.company_id=jobs.company_id AND LOWER(i.name)=LOWER(?))`);
    bindings.push(input.investor);
  }
  if (input.newSince) {
    where.push("jobs.first_seen_at >= ?");
    bindings.push(input.newSince);
  }
  if (input.postedSince) {
    where.push("jobs.published_at >= ?");
    bindings.push(input.postedSince);
  }
  if (/^early$/i.test(input.stage || "")) where.push(`LOWER(companies.stage) IN (${EARLY_STAGES.map((stage) => `'${stage}'`).join(", ")})`);
  else if (/^unknown$/i.test(input.stage || "")) where.push("LOWER(COALESCE(companies.stage, '')) IN ('', 'not published', 'unknown')");
  else equalInsensitive("companies.stage", input.stage);
  if (input.raisedSince) {
    where.push("companies.latest_funding_date >= ?");
    bindings.push(input.raisedSince);
  }
  const payMissing = `${annualPaySql("high")} IS NULL`;
  const hiddenMode = input.includeUnstated ? null : input.unstatedOnly;
  const payAsked = Boolean(input.minPay || input.maxPay);
  if (hiddenMode === "any") {
    if (payAsked) {
      const statedPay = [
        input.minPay ? `${annualPaySql("high")} >= ?` : null,
        input.maxPay ? `${annualPaySql("low")} <= ?` : null,
      ].filter(Boolean).join(" AND ");
      where.push(`(${payMissing} OR (${statedPay}))`);
      if (input.minPay) bindings.push(input.minPay);
      if (input.maxPay) bindings.push(input.maxPay);
    }
  } else if (hiddenMode === "pay") {
    if (payAsked) where.push(payMissing);
  } else {
    if (input.minPay) {
      where.push(input.includeUnstated ? `(${payMissing} OR ${annualPaySql("high")} >= ?)` : `${annualPaySql("high")} >= ?`);
      bindings.push(input.minPay);
    }
    if (input.maxPay) {
      where.push(input.includeUnstated ? `(${payMissing} OR ${annualPaySql("low")} <= ?)` : `${annualPaySql("low")} <= ?`);
      bindings.push(input.maxPay);
    }
  }
  if (input.entryLevel) {
    where.push(`(jobs.min_years IS NULL OR jobs.min_years <= ${ENTRY_LEVEL_YEARS})`);
    where.push(NO_SENIOR_TITLE);
  }
  if (input.visa === "not_stated") {
    where.push("jobs.requirements_version > 0 AND jobs.visa_sponsorship IS NULL");
  } else if (input.visa) {
    where.push("jobs.visa_sponsorship = ?");
    bindings.push(input.visa);
  }
  if (input.hideNoSponsorship) where.push("COALESCE(jobs.visa_sponsorship, '') <> 'not_offered'");
  if (input.hideUsPersonsOnly) {
    where.push("COALESCE(jobs.work_eligibility, '') NOT IN ('us_citizens_only', 'us_persons_only')");
  }
  const myBounds = input.myYears === null ? null : yearsThatFit(input.myYears);
  const statedYears = (target: unknown[]) => {
    const parts: string[] = [];
    if (myBounds) {
      parts.push("jobs.min_years >= ?");
      target.push(myBounds.from);
      if (myBounds.to !== null) {
        parts.push("jobs.min_years <= ?");
        target.push(myBounds.to);
      }
    }
    if (input.maxYears !== null) {
      parts.push("jobs.min_years <= ?");
      target.push(input.maxYears);
    }
    return parts.length ? `(${parts.join(" AND ")})` : null;
  };
  const earlyYears = input.myYears !== null && input.myYears <= START_YEARS;
  const missingYears = earlyYears ? `(jobs.min_years IS NULL AND ${NO_SENIOR_TITLE})` : "jobs.min_years IS NULL";
  if (hiddenMode === "any") {
    if (input.myYears !== null) {
      where.push(`(${missingYears} OR ${statedYears(bindings)})`);
    } else if (input.maxYears !== null) {
      where.push("(jobs.min_years IS NULL OR jobs.min_years <= ?)");
      bindings.push(input.maxYears);
    }
    const missing = [
      ...(payAsked ? [payMissing] : []),
      ...(input.myYears !== null ? [missingYears] : []),
    ];
    if (missing.length) where.push(`(${missing.join(" OR ")})`);
  } else if (input.myYears !== null) {
    const stated = statedYears(bindings)!;
    where.push(input.includeUnstated ? `(${stated} OR ${missingYears})` : `(jobs.min_years IS NOT NULL AND ${stated})`);
  } else if (input.maxYears !== null) {
    where.push("(jobs.min_years IS NULL OR jobs.min_years <= ?)");
    bindings.push(input.maxYears);
  }
  if (input.postingKind === "pitch") {
    where.push("jobs.posting_kind IN ('open_application', 'role_pool')");
  } else if (input.postingKind && input.postingKind !== "any") {
    where.push("jobs.posting_kind = ?");
    bindings.push(input.postingKind);
  }
  if (input.jobIds) {
    // Without the index by id, "+" keeps SQLite on the search index for a long list: to look up each id reads the job rows, with the posting text.
    byId = hasWordIndex;
    where.push(`${!byId && input.jobIds.length > 300 ? "+" : ""}jobs.id IN (SELECT value FROM json_each(?))`);
    bindings.push(JSON.stringify(input.jobIds));
  }
  if (excludedCompanyIds.length) {
    where.push("jobs.company_id NOT IN (SELECT value FROM json_each(?))");
    bindings.push(JSON.stringify(excludedCompanyIds));
  }
  const predicate = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  // CROSS JOIN makes SQLite start at jobs, where jobs_search_v2_idx holds every
  // column above. A search must not read the job rows: the posting text is in
  // them, and a few searches in a row then overload the database.
  const from = `${byId ? ` FROM jobs INDEXED BY ${JOBS_BY_ID_INDEX_NAME}` : " FROM jobs"} CROSS JOIN companies ON companies.id=jobs.company_id`;
  // Only these orders rank by relevance; any other sort is kept as asked.
  const ranked = ["signal", "newest_match"].includes(input.sort) && input.rankText ? parseQueryMatch(input.rankText) : [];
  const rank = ranked.length ? rankSql("jobs.title", "companies.name", ranked) : null;
  const zeroFirst = input.myYears === 0 && ["signal", "newest_match", "posted"].includes(input.sort)
    ? "CASE WHEN jobs.min_years = 0 THEN 0 ELSE 1 END, " : "";
  return {
    countSql: `SELECT COUNT(*) AS total${from}${predicate}`,
    /** The ids alone, in no order. It always has a WHERE, so a caller can add to it. */
    idsSql: `SELECT jobs.id${from}${predicate}`,
    dataSql: `SELECT ${columns}${from}${predicate} ORDER BY ${input.sort === "signal" || rank ? `${YEAR_OLD_LAST}, ` : ""}${zeroFirst}${rank ? `${rank}, ` : ""}${ORDER_BY[input.sort]} LIMIT ? OFFSET ?`,
    bindings,
  };
}
