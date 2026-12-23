import {
  normalizeRoleFamily,
  ROLE_FAMILIES,
  ROLE_FAMILY_ALIASES,
  type RoleFamily,
} from "./job-normalization";

export const EMPLOYMENT_TYPES = [
  "Full time",
  "Part time",
  "Contract",
  "Temporary",
  "Internship",
] as const;

export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

const EMPLOYMENT_TYPE_ALIASES: Readonly<Record<string, EmploymentType>> = {
  fulltime: "Full time",
  "full-time": "Full time",
  "full time": "Full time",
  permanent: "Full time",
  parttime: "Part time",
  "part-time": "Part time",
  "part time": "Part time",
  contract: "Contract",
  contractor: "Contract",
  freelance: "Contract",
  temporary: "Temporary",
  temp: "Temporary",
  internship: "Internship",
  intern: "Internship",
};

export function normalizeEmploymentType(value: string): EmploymentType | null {
  const normalized = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  const canonical = EMPLOYMENT_TYPES.find(
    (type) => type.toLowerCase() === normalized
  );
  return canonical || EMPLOYMENT_TYPE_ALIASES[normalized.replace(/ /g, "")] ||
    EMPLOYMENT_TYPE_ALIASES[normalized] || null;
}

export type NaturalLanguageJobFilters = {
  q: string | null;
  status: "verified_open" | "verified_closed" | "all" | null;
  company: string | null;
  role_family: RoleFamily | null;
  location: string | null;
  remote_status: "Remote" | "Hybrid" | "On-site" | null;
  employment_type: EmploymentType | null;
  /** First seen by OH SHI after this time. */
  new_since: string | null;
  /** Posted by the employer after this time. */
  posted_since: string | null;
  stage: string | null;
};

export type NaturalLanguageJobQuery = {
  input: string;
  filters: NaturalLanguageJobFilters;
  /** All title words of the query, also when they became a role family. Used to rank. */
  rankText: string | null;
  interpretation: string;
  warnings: string[];
};

// These name one job, not a family: "chief of staff" must not return every
// Operations job. They stay in q and match on the title.
const JOB_TITLE_ALIASES = new Set(["chief_of_staff", "recruiter", "analyst", "scientist", "designer"]);

const ROLE_PHRASES = [
  ...ROLE_FAMILIES.map((role) => [role, role] as const),
  ...Object.entries(ROLE_FAMILY_ALIASES).filter(([alias]) => !JOB_TITLE_ALIASES.has(alias)).map(([alias, role]) =>
    [alias.replace(/_/g, " "), role] as const
  ),
].sort(([left], [right]) => right.length - left.length);

const ARRANGEMENTS = [
  ["work from home", "Remote"],
  ["work-from-home", "Remote"],
  ["on site", "On-site"],
  ["on-site", "On-site"],
  ["onsite", "On-site"],
  ["remote", "Remote"],
  ["wfh", "Remote"],
  ["hybrid", "Hybrid"],
] as const;

const EMPLOYMENT_PHRASES = [
  ...EMPLOYMENT_TYPES.map((type) => [type, type] as const),
  ...Object.entries(EMPLOYMENT_TYPE_ALIASES).map(([alias, type]) =>
    [alias.replace(/_/g, " "), type] as const
  ),
].sort(([left], [right]) => right.length - left.length);

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function consumePhrase(
  text: string,
  phrases: readonly (readonly [string, string])[]
) {
  for (const [phrase, value] of phrases) {
    const match = new RegExp(`\\b${escapeRegExp(phrase).replace(/ /g, "[\\s-]+")}\\b`, "i").exec(text);
    if (!match) continue;
    return {
      value,
      text: text.slice(0, match.index) + " " +
        text.slice(match.index + match[0].length),
    };
  }
  return { value: null, text };
}

function consumeCapturedPhrase(text: string, expression: RegExp) {
  const match = expression.exec(text);
  if (!match?.[1]) return { value: null, text };
  return {
    value: match[1].trim(),
    text: text.slice(0, match.index) + " " +
      text.slice(match.index + match[0].length),
  };
}

const SENIORITY = /\b(?:senior|sr|junior|jr|lead|staff|principal|founding|head|entry[- ]level|mid[- ]level|new grad)\b/gi;

/**
 * Turns role words into a role family only when nothing else but seniority is
 * left: "sales jobs" is a family, "sales development representative" is a title.
 */
function consumeRoleFamily(text: string) {
  let family: RoleFamily | null = null;
  let rest = text;
  for (;;) {
    const role = consumePhrase(rest, ROLE_PHRASES
      .map(([phrase, value]) => [phrase, normalizeRoleFamily(value) || value] as const)
      .filter(([, value]) => !family || value === family));
    if (!role.value) break;
    family = role.value as RoleFamily;
    rest = role.text;
  }
  const { q } = splitDescriptions(rest);
  return family && !cleanResidual((q || "").replace(SENIORITY, " ")) ? { value: family, text: rest } : { value: null, text };
}

const STAGE = /\b(pre[- ]?seed|seed|series[- ]([a-f]))(?:[- ]stage)?\b(?!\s+(?:health|round))/i;

const DESCRIPTIVE_COMPANY =
  /^(?:(?:an?|the|any|some|early|stage|growing|small|new|ai|fintech|edtech|legaltech|healthtech|healthcare|biotech|climate|cleantech|cybersecurity|security|robotics|hardware|consumer|enterprise|developer|tools|saas|b2b|startups?|compan(?:y|ies))[\s-]*)+$/i;

const COMPANY =
  /\b(?:at|from|with)\s+(.+?)(?=\s+(?:in|near|around|remote|hybrid|on[- ]?site|full[- ]?time|part[- ]?time|contract(?:or)?|temporary|intern(?:ship)?|jobs?|roles?|positions?|added|posted|since)\b|$)/i;
const LOCATION =
  /\b(?:in|near|around)\s+(.+?)(?=\s+(?:at|from|with|remote|hybrid|on[- ]?site|full[- ]?time|part[- ]?time|contract(?:or)?|temporary|intern(?:ship)?|jobs?|roles?|positions?|added|posted|since)\b|$)/i;

/** Takes the company and location phrases out; "at a fintech startup" stays as words to match. */
function splitDescriptions(text: string) {
  const company = consumeCapturedPhrase(text, COMPANY);
  const described = company.value !== null && DESCRIPTIVE_COMPANY.test(company.value.trim());
  const found = consumeCapturedPhrase(described ? `${company.text} ${company.value}` : company.text, LOCATION);
  // "in healthcare" names an industry, not a place.
  const industry = found.value !== null && DESCRIPTIVE_COMPANY.test(found.value.trim());
  const location = industry ? { value: null, text: `${found.text} ${found.value}` } : found;
  return {
    company: described ? null : company.value,
    location: location.value?.replace(/^the\s+(?=bay area)/i, "").replace(/\s+(?:startups?|compan(?:y|ies))\s*$/i, "").replace(/(?:[\s,;.!?]+(?:or|and)?)+$/i, "").trim() || null,
    q: location.text,
  };
}

function startOfUtcDay(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function newSinceForPhrase(phrase: string, now: Date) {
  const start = startOfUtcDay(now);
  if (phrase === "today") return start;
  if (phrase === "last 24 hours") return new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (phrase === "this week") {
    const daysSinceMonday = (start.getUTCDay() + 6) % 7;
    start.setUTCDate(start.getUTCDate() - daysSinceMonday);
    return start;
  }
  return null;
}

function cleanResidual(text: string) {
  return text
    .replace(/[.!?]/g, " ")
    .replace(
      /\b(?:find|show|search|looking for|please|give me|me|my|i|want|best|top|great|good|interesting|relevant|opportunit(?:y|ies)|startups?|compan(?:y|ies)|hiring|jobs?|roles?|positions?|openings?|that|are|is|with|and|for|the|a|an|posted|published|added|new(?!\s+(?:york|jersey|mexico|hampshire|orleans|haven|grad))|since|this|week|today)\b/gi,
      " "
    )
    // "chief of staff" keeps its "of"; a loose one goes.
    .replace(/^\s*of\b|\bof\s*$/gi, " ")
    .replace(/\s*,\s*/g, " or ")
    .replace(/\s+/g, " ")
    .replace(/\bor(?: or)+\b/gi, "or")
    .replace(/^\s*(?:or\s+)+|^\s*or\s*$|(?:\s+or)+\s*$/gi, "")
    .trim() || null;
}

function interpretationFor(filters: NaturalLanguageJobFilters, input: string) {
  const parts = [
    filters.status === "verified_closed" ? "verified closed" : null,
    filters.status === "all" ? "all job states" : null,
    filters.role_family,
    filters.employment_type,
    filters.remote_status,
    filters.location ? `near ${filters.location}` : null,
    filters.company ? `at ${filters.company}` : null,
    filters.stage ? `${filters.stage} companies` : null,
    filters.posted_since ? `posted since ${filters.posted_since.slice(0, 10)}` : null,
    filters.new_since ? `added since ${filters.new_since.slice(0, 10)}` : null,
    filters.q ? `matching “${filters.q}”` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length
    ? `Searching ${parts.join(" · ")}`
    : `Searching for “${input.trim()}”`;
}

export function parseNaturalLanguageJobSearch(
  input: string,
  now = new Date()
): NaturalLanguageJobQuery {
  const original = input.trim().replace(/\s+/g, " ");
  let remaining = original;
  const warnings: string[] = [];
  const filters: NaturalLanguageJobFilters = {
    q: null,
    status: null,
    company: null,
    role_family: null,
    location: null,
    remote_status: null,
    employment_type: null,
    new_since: null,
    posted_since: null,
    stage: null,
  };

  const status = consumePhrase(remaining, [
    ["closed", "verified_closed"],
    ["open", "verified_open"],
    ["all", "all"],
  ]);
  filters.status = status.value as NaturalLanguageJobFilters["status"];
  remaining = status.text;

  const arrangement = consumePhrase(remaining, ARRANGEMENTS);
  filters.remote_status = arrangement.value as NaturalLanguageJobFilters["remote_status"];
  remaining = arrangement.text;

  const employment = consumePhrase(remaining, EMPLOYMENT_PHRASES);
  filters.employment_type = employment.value as NaturalLanguageJobFilters["employment_type"];
  remaining = employment.text;

  const lastDays = /\b(?:(added|new|posted|published)\s+)?(?:in|within|over|from)?\s*(?:the\s+)?(?:(?:last|past)\s+(?:(\d{1,3})\s+(day|week)s?|(week|month))|(yesterday))\b/i.exec(remaining);
  const postedWeek = /\b(?:posted|published)\s+(last 24 hours|today|this week)\b/i.exec(remaining);
  if (lastDays) {
    const days = lastDays[5] ? 1 : lastDays[4] ? (/week/i.test(lastDays[4]) ? 7 : 30)
      : Number(lastDays[2]) * (/week/i.test(lastDays[3]) ? 7 : 1);
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    if (/^(?:added|new)$/i.test(lastDays[1] || "")) filters.new_since = since;
    else filters.posted_since = since;
    remaining = remaining.slice(0, lastDays.index) + " " + remaining.slice(lastDays.index + lastDays[0].length);
  } else if (postedWeek) {
    filters.posted_since = newSinceForPhrase(postedWeek[1].toLowerCase(), now)?.toISOString() || null;
    remaining = remaining.slice(0, postedWeek.index) + " " + remaining.slice(postedWeek.index + postedWeek[0].length);
  }

  const relativeDate = /\b(?:(?:added|posted|new)\s+)?(last 24 hours|today|this week)\b/i.exec(remaining);
  if (relativeDate) {
    filters.new_since = newSinceForPhrase(relativeDate[1].toLowerCase(), now)?.toISOString() || null;
    remaining = remaining.slice(0, relativeDate.index) + " " +
      remaining.slice(relativeDate.index + relativeDate[0].length);
  } else {
    const explicitDate = /\bsince\s+([a-z]+\s+\d{1,2},\s+\d{4}|\d{4}-\d{2}-\d{2})\b/i.exec(remaining);
    if (explicitDate) {
      const parsed = Date.parse(explicitDate[1]);
      if (Number.isFinite(parsed)) filters.new_since = new Date(parsed).toISOString();
      remaining = remaining.slice(0, explicitDate.index) + " " +
        remaining.slice(explicitDate.index + explicitDate[0].length);
    }
  }

  const stage = STAGE.exec(remaining);
  if (stage) {
    filters.stage = stage[2] ? `Series ${stage[2].toUpperCase()}` : /^pre/i.test(stage[1]) ? "Pre-seed" : "Seed";
    remaining = remaining.slice(0, stage.index) + " " + remaining.slice(stage.index + stage[0].length);
    warnings.push("Most companies have no known stage yet, so a stage filter hides them.");
  }

  // "sdr, recruiter or analyst" lists job titles; do not turn one into a family.
  const listsTitles = / or /i.test(` ${cleanResidual(splitDescriptions(remaining).q) || ""} `);
  const role = listsTitles ? { value: null, text: remaining } : consumeRoleFamily(remaining);
  filters.role_family = role.value;
  const split = splitDescriptions(role.text);
  filters.company = split.company;
  filters.location = split.location;
  filters.q = cleanResidual(split.q);
  const rankText = role.value ? cleanResidual(splitDescriptions(remaining).q) : filters.q;
  if (filters.q && filters.q.length < 2) {
    warnings.push(`The remaining search text “${filters.q}” is very short.`);
  }

  return {
    input: original,
    filters,
    rankText,
    interpretation: interpretationFor(filters, original),
    warnings,
  };
}
