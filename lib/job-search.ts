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
import { matchSql, normalizedSql, parseQueryMatch, rankSql } from "./job-query-match";
import { PAY_UNKNOWN } from "./pay-range";

export const JOB_SORTS = [
  "signal", "title", "title_desc", "company", "company_desc", "sector",
  "dept", "loc", "comp_low", "comp_high", "recent", "oldest", "listed", "listed_oldest",
] as const;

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
  provider: string | null;
  investor: string | null;
  /** First seen by OH SHI. */
  newSince: string | null;
  /** Posted by the employer. Jobs without a posting date do not match. */
  postedSince: string | null;
  stage: string | null;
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

function one(params: URLSearchParams, name: string) {
  const values = params.getAll(name);
  if (values.length > 1) throw new JobSearchError(`Parameter "${name}" may appear only once.`);
  return values[0]?.trim() || null;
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

export const JOB_SEARCH_PARAMETERS = new Set([
  "q", "status", "company", "sector", "role_family", "location", "country",
  "remote_status", "has_pay", "employment_type", "provider", "investor", "new_since", "posted_since", "stage", "sort",
  "limit", "offset", "page", "cursor", "include_closed", "view",
]);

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
  options: { defaultLimit?: number; allowPage?: boolean; allowOffset?: boolean } = {}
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
  const rawQuery = one(params, "q");
  const natural = rawQuery ? parseNaturalLanguageJobSearch(rawQuery) : null;
  const status = statusRaw !== null
    ? statusRaw
    : includeClosedRaw !== null
      ? includeClosed ? "all" : "verified_open"
      : natural?.filters.status || "verified_open";
  if (!["verified_open", "verified_closed", "all"].includes(status)) {
    throw new JobSearchError("status must be verified_open, verified_closed, or all.");
  }
  const sortRaw = one(params, "sort") || "signal";
  if (!(JOB_SORTS as readonly string[]).includes(sortRaw)) {
    throw new JobSearchError(`sort must be one of: ${JOB_SORTS.join(", ")}.`);
  }
  const limit = boundedInteger(params, "limit", options.defaultLimit || 50, 1, 100);
  const page = options.allowPage ? boundedInteger(params, "page", 1, 1, 100_000) : 1;
  const cursor = one(params, "cursor");
  if (cursor && (params.has("offset") || params.has("page"))) {
    throw new JobSearchError("Use cursor, offset, or page; do not combine pagination modes.");
  }
  let cursorOffset = 0;
  if (cursor) {
    const match = /^v2\.jobs\.(\d+)$/.exec(cursor);
    if (!match) throw new JobSearchError("Invalid cursor for jobs.");
    cursorOffset = Number(match[1]);
    if (!Number.isSafeInteger(cursorOffset) || cursorOffset < 0) {
      throw new JobSearchError("Invalid cursor for jobs.");
    }
  }
  const explicitOffset = options.allowOffset ? boundedInteger(params, "offset", 0, 0, 10_000_000) : 0;
  const since = (name: string) => {
    const value = one(params, name);
    if (value === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) || !Number.isFinite(Date.parse(value))) {
      throw new JobSearchError(`${name} must be an ISO-8601 date or timestamp.`);
    }
    return new Date(Date.parse(value)).toISOString();
  };
  const newSince = since("new_since");
  const postedSince = since("posted_since");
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
  const countryRaw = one(params, "country");
  if (countryRaw && !(COUNTRY_FILTERS as readonly string[]).includes(countryRaw)) {
    throw new JobSearchError(`country must be one of: ${COUNTRY_FILTERS.join(", ")}.`);
  }
  // "engineer in Canada" means the country, so it must also find "Toronto".
  const naturalCountry = countryFromCountryPhrase(natural?.filters.location);
  const naturalLocation = naturalCountry ? null : natural?.filters.location;
  const naturalQ = natural?.filters.q || null;
  const hasPayRaw = one(params, "has_pay");
  if (params.has("has_pay") && !["true", "false"].includes(hasPayRaw || "")) {
    throw new JobSearchError("has_pay must be true or false.");
  }
  return {
    q: naturalQ,
    status: status as JobSearchInput["status"],
    company: one(params, "company") || natural?.filters.company || null,
    sector: one(params, "sector"),
    roleFamily,
    location: placeName(one(params, "location") || naturalLocation || null),
    country: (countryRaw as CountryFilter | null) || naturalCountry,
    remoteStatus: one(params, "remote_status") || natural?.filters.remote_status || null,
    hasPay: hasPayRaw === "true",
    employmentType,
    provider: one(params, "provider"),
    investor: one(params, "investor"),
    newSince: newSince || natural?.filters.new_since || null,
    postedSince: postedSince || natural?.filters.posted_since || null,
    stage: one(params, "stage") || natural?.filters.stage || null,
    rankText: natural?.rankText || null,
    interpretation: natural?.interpretation || null,
    warnings: natural?.warnings || [],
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
  return `(CASE WHEN jobs.compensation LIKE '$%' OR jobs.compensation LIKE 'CA$%' THEN
    CAST(${figure} AS REAL)
    * CASE WHEN jobs.compensation LIKE '%/hr%' OR jobs.compensation LIKE '%hourly%' THEN 2.08
      WHEN jobs.compensation LIKE '%/day%' THEN 0.26 WHEN jobs.compensation LIKE '%/wk%' THEN 52
      WHEN jobs.compensation LIKE '%/mo%' THEN 12 ELSE 1 END
    * CASE WHEN jobs.compensation LIKE 'CA$%' THEN 0.72 ELSE 1 END END)`;
}

const ORDER_BY: Record<JobSort, string> = {
  signal: `ROW_NUMBER() OVER (
    PARTITION BY jobs.company_id
    ORDER BY jobs.first_seen_at DESC, jobs.id ASC
  ) ASC, companies.hiring_score DESC, companies.name COLLATE NOCASE ASC, jobs.id ASC`,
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

const SEARCH_TEXT = normalizedSql(`jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry`);

/**
 * `countryLocations` holds the stored location texts that match input.country.
 * SQL cannot read a country out of free text, so searchJobs works them out first.
 */
export function buildJobSearchSql(
  input: JobSearchInput,
  columns: string,
  countryLocations: string[] = []
) {
  const where: string[] = [];
  const bindings: unknown[] = [];
  const equalInsensitive = (column: string, value: string | null) => {
    if (!value) return;
    where.push(`LOWER(${column}) = LOWER(?)`);
    bindings.push(value);
  };
  if (input.status !== "all") {
    where.push("jobs.status = ?");
    bindings.push(input.status);
  }
  if (input.q) {
    const alternatives = parseQueryMatch(input.q);
    if (alternatives.length) where.push(matchSql(SEARCH_TEXT, alternatives));
  }
  if (input.company) {
    where.push("(LOWER(companies.id)=LOWER(?) OR LOWER(companies.slug)=LOWER(?) OR LOWER(companies.name)=LOWER(?))");
    bindings.push(input.company, input.company, input.company);
  }
  equalInsensitive("companies.sector", input.sector);
  equalInsensitive("jobs.role_family", input.roleFamily);
  if (input.location) {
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
  if (input.employmentType) {
    where.push(
      "LOWER(REPLACE(REPLACE(REPLACE(jobs.employment_type, '-', ''), ' ', ''), '_', '')) = " +
      "LOWER(REPLACE(REPLACE(REPLACE(?, '-', ''), ' ', ''), '_', ''))"
    );
    bindings.push(input.employmentType);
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
  equalInsensitive("companies.stage", input.stage);
  const predicate = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const from = " FROM jobs JOIN companies ON companies.id=jobs.company_id";
  // Only the default order ranks by relevance; an explicit sort is kept as asked.
  const ranked = input.sort === "signal" && input.rankText ? parseQueryMatch(input.rankText) : [];
  const rank = ranked.length ? rankSql(normalizedSql("jobs.title"), normalizedSql("companies.name"), ranked) : null;
  return {
    countSql: `SELECT COUNT(*) AS total${from}${predicate}`,
    dataSql: `SELECT ${columns}${from}${predicate} ORDER BY ${rank ? `${rank}, ` : ""}${ORDER_BY[input.sort]} LIMIT ? OFFSET ?`,
    bindings,
  };
}
