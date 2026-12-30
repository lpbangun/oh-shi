import {
  normalizeRoleFamily,
  ROLE_FAMILIES,
  ROLE_FAMILY_ALIASES,
  type RoleFamily,
} from "./job-normalization";
import { parseQueryMatch } from "./job-query-match";
import { takePlaces } from "./places";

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
  internships: "Internship",
  intern: "Internship",
  interns: "Internship",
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
  /** The second one of "part-time or contract". */
  or_employment_type: EmploymentType | null;
  /** "in the US", "Canada only". A city is a location. */
  country: "us" | "ca" | null;
  /** The company raised money not long ago. */
  raised_recently: boolean;
  /** First seen by OH SHI after this time. */
  new_since: string | null;
  /** Posted by the employer after this time. */
  posted_since: string | null;
  /** A stage, or "early" for Seed and Series A. */
  stage: string | null;
  /** Lowest yearly pay, in thousands. */
  min_pay: number | null;
  max_pay?: number | null;
  max_years: number | null;
  /** The person starts their career: leave out senior titles. */
  entry_level: boolean;
};

export type NaturalLanguageJobQuery = {
  input: string;
  filters: NaturalLanguageJobFilters;
  /** All title words of the query, also when they became a role family. Used to rank. */
  rankText: string | null;
  /** What is left of the sentence in the person's own words, for the search by meaning. */
  wish: string | null;
  /** What the company does: "at a marketing startup" gives "marketing". */
  topic: string | null;
  /** True when the place is not a listed one, so it can be a wrong reading of "in ...". */
  guessedLocation: boolean;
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
    const match = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, "i").exec(text);
    if (!match) continue;
    return {
      value,
      phrase: match[0],
      text: text.slice(0, match.index) + " " +
        text.slice(match.index + match[0].length),
    };
  }
  return { value: null, phrase: null, text };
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
  let phrase: string | null = null;
  let rest = text;
  for (;;) {
    const role = consumePhrase(rest, ROLE_PHRASES
      .map(([phrase, value]) => [phrase, normalizeRoleFamily(value) || value] as const)
      .filter(([, value]) => !family || value === family));
    if (!role.value) break;
    family = role.value as RoleFamily;
    phrase ||= role.phrase;
    rest = role.text;
  }
  const { q } = splitDescriptions(rest);
  return family && !cleanResidual((q || "").replace(SENIORITY, " ")) ? { value: family, text: rest, phrase } : { value: null, text, phrase: null };
}

const STAGE = /\b(pre[- ]?seed|seed|series[- ]([a-f]))(?:[- ]stage)?\b(?!\s+(?:health|round))/i;

const DESCRIPTIVE_COMPANY =
  /^(?:(?:an?|the|any|some|early|stage|growing|small|new|ai|fintech|edtech|legaltech|healthtech|healthcare|biotech|climate|cleantech|cybersecurity|security|robotics|hardware|consumer|enterprise|developer|tools|saas|b2b|startups?|compan(?:y|ies))[\s-]*)+$/i;

const COMPANY =
  /\b(?:at|from|with)\s+(.+?)(?=\s+(?:in|near|around|remote|hybrid|on[- ]?site|full[- ]?time|part[- ]?time|contract(?:or)?|temporary|intern(?:ship)?|jobs?|roles?|positions?|added|posted|since)\b|$)/i;
const LOCATION =
  /\b(?:in|near|around)\s+(.+?)(?=\s+(?:at|from|with|remote|hybrid|on[- ]?site|full[- ]?time|part[- ]?time|contract(?:or)?|temporary|intern(?:ship)?|jobs?|roles?|positions?|added|posted|since|for|paying|but|that)\b|$)/i;

/** "at stripe" and "from Stripe" name a company; "with my hands" and "at the client site" do not. */
function namesCompany(match: RegExpExecArray | null) {
  if (!match) return false;
  if (/^[A-Z0-9]/.test(match[1])) return true;
  return /^at\b/i.test(match[0]) && !/^(?:an?|the|my|our|your|their|least|all|any)\b/i.test(match[1]) && match[1].trim().split(/\s+/).length <= 3;
}

/** "New York, or" ends with words that join nothing. */
function withoutLooseEnd(text: string) {
  let end = text;
  for (;;) {
    const next = end.replace(/[\s,;.!?]+$/, "").replace(/[\s,;.!?](?:or|and)$/i, "");
    if (next === end) return end.trim();
    end = next;
  }
}

/** Takes the company and location phrases out; "at a fintech startup" stays as words to match. */
function splitDescriptions(text: string) {
  const company = namesCompany(COMPANY.exec(text)) ? consumeCapturedPhrase(text, COMPANY) : { value: null, text };
  const described = company.value !== null && DESCRIPTIVE_COMPANY.test(company.value.trim());
  const location = consumeCapturedPhrase(described ? `${company.text} ${company.value}` : company.text, LOCATION);
  return {
    company: described ? null : company.value,
    location: location.value && withoutLooseEnd(location.value.replace(/^the\s+(?=bay area)/i, "")) || null,
    q: location.text,
  };
}

const AMOUNT = "\\$?\\s*(\\d{1,3}(?:,\\d{3})+|\\d{2,3}(?=\\s*k\\b)|\\d{5,6})(?:\\s*k\\b)?";
const PER = "(?:\\s*(?:usd|dollars))?(?:\\s*(?:(?:a|an|per)\\s+|\\/\\s*)(year|yr|annum|hour|hr)\\b|\\s+(?:salary|pay|base)\\b)?";
const PAY = new RegExp("(?:\\b(?:that|which|and|with|for)\\s+)*(?:\\b(?:an?|the)\\s+)?(?:\\b(?:pays?|paying|salary|earning|making)\\s+(?:of\\s+|is\\s+)?)?" +
  "(?:\\b(over|above|more than|at least|minimum(?: of)?|min|from|starting at|under|below|less than|up to)\\s+)?" +
  "(?:" + AMOUNT + "|\\$\\s*(\\d{2,3})(?!\\d))\\s*(?:\\+|or more|and up)?" + PER, "i");
/** "3 years in customer success": the number is the experience, the rest stays. */
const YEARS_IN = /\b(?:i have\s+|with\s+)?(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s+(?=(?:in|as|of|doing|working)\b)/i;
const YEARS = /\b(?:with\s+|i have\s+)?(?:about\s+|only\s+|under\s+|less than\s+|up to\s+)?(\d{1,2})\s*\+?\s*(?:years?|yrs?)(?:'|’)?(?:\s+of)?(?:\s+\w+)?\s+(?:experience|exp)\b/i;
const ENTRY_LEVEL = /\b(?:entry[- ]level|junior|jr|new[- ]grads?|(?:recent|new|fresh)\s+(?:(?!graduate)\w+\s+){0,3}graduates?|(?:my\s+|a\s+)?first (?:real\s+)?job(?:\s+(?:after|out of|from)\s+(?:college|university|school))?|(?:right|straight|fresh)?\s*(?:after|out of) (?:college|university|school)|(?:with\s+)?no experience(?:\s+(?:needed|required|necessary))?)\b/gi;
/** "I just graduated with a CS degree and": the sentence is about the person, not the work. */
const GRADUATED = /\b(?:i\s+)?(?:have\s+|am\s+)?(?:just\s+|recently\s+)?(?:graduated|(?:finished|completed|left|got|finishing|leaving)(?=\s+(?:(?!and\b)[\w.]+\s+){0,4}(?:degree|college|university|school|studies|bachelor|master)))(?:\s+(?!(?:and|want|need|looking)\b)[\w.']+){0,6}(?:\s*,|\s+and\b)?/i;
/** "my first software job" keeps "software". */
const FIRST_JOB = /\b(?:my\s+|an?\s+)?(?:very\s+)?(?:first|entry)\s+((?:(?!job)\w+\s+){0,2})(?:jobs?|roles?|positions?)\b/i;

const COUNTRY = /(?<!\bat\s)(?:\b(?:based\s+|anywhere\s+)?(?:in|within|across|from)\s+(?:the\s+)?(?:(us|u\.s\.|usa|united states)|(canada))(?![\w])|\b(?:the\s+)?(?:(US|USA|U\.S\.|[Uu]nited [Ss]tates)|([Cc]anada))(?![\w]))(?:[- ](?:only|based|wide)\b)?/;
const COUNTRY_ANY_CASE = new RegExp(COUNTRY.source.replace("(us|u\\.s\\.|usa|united states)|(canada)", "([Uu][Ss][Aa]?|[Uu]\\.[Ss]\\.|[Uu]nited [Ss]tates)|([Cc]anada)"));
/** "remote us": lower case is the country only next to a word that asks for it. */
const REMOTE_US = /\b(remote)[\s,(]+usa?\b|\busa?\s+(remote)\b|\busa?\s+only\b/i;

const RAISED = /\b(?:(?:that|which|who)\s+)?(?:(?:have|has|had|just|recently)\s+)*(?:raised\s+(?:(?:money|funding|funds|capital|a\s+(?:new\s+)?round)(?:\s+(?:recently|lately|this\s+(?:month|year)))?|recently|lately)|(?:recently|newly|just|freshly)[- ](?:raised|funded))\b/i;
const NOT_REMOTE = /[\s,]*\b(?:but\s+)?(?:not|no|non|never)[- ](?:fully\s+)?remote\b/i;
/** "in an operations role", "a finance position": the words between name the work, not a place. */
const IN_A_ROLE = /\b(?:in|as|for|into|to be in|want|need)\s+an?\s+((?:(?!at\b|in\b)[\w&/-]+\s+){1,4}?)(?:roles?|positions?|jobs?)\b/i;
/** "want to move from consulting into strategy": only what comes after counts, except when that is a company field. */
const MOVE_TO = /^(.*?)\b(?:(?:want|wants|wanting|looking|hoping|trying|like|ready)\s+to\s+)?(?:mov(?:e|ing)|switch(?:ing)?|break(?:ing)?|transition(?:ing)?|get(?:ting)?|go(?:ing)?)\s+(?:over\s+)?(?:from\s+.+?\s+)?(?:into|to)\s+(?!the\s+(?:us|usa)\b)(.+)$/i;

/** "I used to be a teacher and want ...": the past job is not the one that is asked, but only if a wish follows. */
const PAST_WORK = /\b(?:i\s+used to (?:be|work)|i\s+(?:have\s+)?(?:previously\s+|formerly\s+)?(?:was|worked)|(?:i\s+am\s+|i'm\s+)?(?:an?\s+)?former)\s+(?:(?:as\s+)?an?\s+|in\s+|at\s+)?(?:(?!(?:and|but|who|want|look)\b)[\w-]+(?![\w-])\s*){1,4}(?:\b(?:and|but|who)\b|,)(?=.*\b(?:want|wants|looking|look|move|moving|switch|switching|like|love|interested|find|into|need)\b)/i;

function takeCountry(text: string) {
  const match = COUNTRY_ANY_CASE.exec(text);
  if (match) return { country: match[1] || match[3] ? "us" as const : "ca" as const, text: `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}` };
  if (REMOTE_US.test(text)) return { country: "us" as const, text: text.replace(REMOTE_US, " $1$2 ") };
  return { country: null, text };
}

/** "over $120K" gives 120; "$30 an hour" gives 62, a full year of 2,080 hours. */
function takePay(text: string) {
  const match = PAY.exec(text);
  const figure = match?.[2] || match?.[3];
  if (!match || !figure) return { minPay: null, text, capped: false };
  const amount = Number(figure.replace(/,/g, ""));
  const minPay = /^h/i.test(match[4] || "") ? Math.round(amount * 2.08) : amount >= 1000 ? Math.round(amount / 1000) : amount;
  const capped = /under|below|less|up to/i.test(match[1] || "");
  return { minPay: capped ? null : minPay, capped, text: `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}` };
}

const SEASON = /\b(?:(?:in|for|during)\s+)?(?:the\s+)?(?:(?:summer|fall|autumn|winter|spring)(?:\s+of)?\s+20\d\d|(?:this|next)\s+(?:summer|fall|autumn|winter|spring))\b/i;
const EARLY = /\b((?:an?|the|any|some)\s+)?(?:very\s+)?early(?:[- ]stage)?\s+((?:[\w-]+\s+){0,2})(startups?|compan(?:y|ies)|teams?)\b/i;
const EARLY_ALONE = /\bearly[- ]stage\b/i;

const INDUSTRY = "(?:ai|artificial intelligence|machine learning|fin-?tech|payments|banking|crypto|web3|blockchain|insurance|insur-?tech|ed-?tech|education|legal ?tech|law|health ?tech|digital health|mental health|health ?care|health|medicine|medtech|bio-?tech|pharma|life sciences|climate(?: ?tech| change)?|clean ?tech|(?:clean |renewable )?energy|sustainability|(?:cyber ?)?security|robotics|hardware|semiconductors?|gaming|video games|games|music|film|media|entertainment|fashion|beauty|food|restaurants?|agriculture|ag-?tech|farming|real estate|prop-?tech|housing|construction|manufacturing|logistics|shipping|transportation|automotive|travel|hospitality|space|aerospace|defen[sc]e|govern?ment|gov-?tech|non-?profits?|e-?commerce|retail|sports|fitness|wellness|dev-?tools|developer tools|ad-?tech|mar-?tech|advertising|(?:the )?creator economy|social media|pets?|childcare)";
const AFTER_TOPIC = "(?=\\s*(?:$|[,.;!?]|\\b(?:in|at|with|that|which|and|or|near|jobs?|roles?|positions?|startups?|compan(?:y|ies)|hybrid|remote|as|to|but|for|who)\\b))";
const COMPANIES = "(?:startups?|compan(?:y|ies)|businesses|firms?|organi[sz]ations?)";
const THAT_DO = new RegExp(`(?:\\b(?:at|for|with|by|from|join)\\s+)?(?:\\b(?:an?|the|any|some)\\s+)?((?:[\\w-]+\\s+){0,2}?)\\b${COMPANIES}\\s+(?:that|which|who)\\s+(?!(?:just |recently |have |has )?(?:raised|hir|pay|offer|sponsor))(.+)$`, "i");
const WORKING_ON = new RegExp(`(?:\\b(?:at|for|with|by|from|join)\\s+)?(?:\\b(?:an?|the|any|some)\\s+)?\\b${COMPANIES}\\s+(working (?:on|in|with)|building|making|helping|fighting|focused on|developing)\\s+(.+)$`, "i");
const KIND_OF_COMPANY = new RegExp(`\\b(?:at|for|with|from|in|by|join)\\s+(?:(an?|the|any|some)\\s+)?((?:[\\w&/+-]+\\s+){1,4}?)(${COMPANIES}|(?:space|industry|sector|field)\\b)`, "i");
const INDUSTRY_COMPANY = new RegExp(`\\b((?:${INDUSTRY})(?:\\s+(?:and|or|&)\\s+${INDUSTRY})?)\\s+(?:${COMPANIES}|space|industry|sector)\\b`, "i");
const IN_INDUSTRY = new RegExp(`\\b(?:work(?:ing)?\\s+(?:on|in|with)|build(?:ing)?|making|in|at|within|for)\\s+(?:(?:an?|the)\\s+)?((?:${INDUSTRY})(?:\\s*(?:,|and|or|&)\\s*${INDUSTRY})*)\\b(?:\\s+(?:space|industry|sector|field))?${AFTER_TOPIC}`, "i");
const ONLY_COMPANIES = new RegExp(`^((?:(?!(?:best|top|good|great|cool|new|hot|find|show|me|the|any|some|startup|hiring|open)\\b)[\\w&/+-]+\\s+){1,4})(?:startups|companies)$`, "i");
const ANY_COMPANY = new RegExp(`\\b(?:at|for|with|in|by|join)\\s+(?:(?:an?|the|any|some)\\s+)?${COMPANIES}\\b`, "i");
const COMPANY_FILLER = /\b(?:early|stage|late|growing|fast|hot|cool|great|good|best|top|small|big|bigger|large|new|young|funded|well|vc|venture|backed|yc|seed|tech|startups?|companies|company|hiring|us|american|canadian|local|interesting|exciting|promising|an?|the|any|some)\b/gi;

const FIELD_WORDS = "(?:sales|marketing|finance|product|design|engineering|operations|ops|data|legal|recruiting|support|customer success|growth|partnerships|communications)";
/** "fintech sales" and "healthcare operations": a company field in front of the work. Fields that are also part of titles ("security engineer") stay out. */
const INDUSTRY_THEN_ROLE = new RegExp(`\\b(?:(fin-?tech|insur-?tech|ed-?tech|legal ?tech|health ?tech|bio-?tech|clean ?tech|climate tech|ag-?tech|prop-?tech|gov-?tech|crypto|web3|blockchain)\\s+(?!(?:and|or|in|at|with|near|for|jobs?|roles?|positions?|work|opportunities|remote|hybrid)\\b)(?=[a-z])|(health ?care|gaming|aerospace|defen[sc]e|e-?commerce)\\s+(?=${FIELD_WORDS}\\b))`, "i");

/** Takes the words about the company's field out: "at a robotics company", "startups that help farmers", "in healthcare". */
function takeTopic(input: string) {
  let text = input;
  const without = (match: RegExpExecArray) => `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`;
  const doing = THAT_DO.exec(text) || WORKING_ON.exec(text);
  if (doing) {
    const before = (doing[1] || "").replace(COMPANY_FILLER, " ").trim();
    // The verb of "companies building X" carries little; "companies that X" keeps all of X.
    return { topic: `${/^(?:working|building|making|focused|developing)/.test(before) ? "" : `${before} `}${doing[2]}`.trim(), text: without(doing) };
  }
  text = text.replace(ANY_COMPANY, " ");
  const kind = KIND_OF_COMPANY.exec(text);
  const field = kind?.[2].replace(COMPANY_FILLER, " ").replace(/\s+/g, " ").trim();
  // "at Acme Company" has no article and one company: that is a name.
  if (kind && field && (kind[1] || /s$/i.test(kind[3]) || /^(?:space|industry|sector|field)$/i.test(kind[3]) || new RegExp(`^${INDUSTRY}$`, "i").test(field))) {
    return { topic: field, text: without(kind) };
  }
  const industry = INDUSTRY_COMPANY.exec(text) || IN_INDUSTRY.exec(text) || ONLY_COMPANIES.exec(text) || INDUSTRY_THEN_ROLE.exec(text);
  return industry ? { topic: (industry[1] || industry[2]).trim(), text: without(industry) } : { topic: null, text };
}

const JOB_FIELD = /^(?:sales|marketing|finance|accounting|product|design|engineering|operations|ops|data|legal|hr|people|recruiting|support|customer (?:success|support)|growth|research|tech|gtm|consulting|partnerships|communications|software|it|admin|administration)$/i;
/** A guess for a place that holds one of these words, or starts like "a ...", names the work. */
const NOT_A_PLACE = /^(?:an?|my|our|your|any|some|person|general|charge)\b|\b(?:sales|marketing|finance|accounting|product|design|engineering|operations|ops|data|legal|recruiting|support|success|growth|research|consulting|partnerships|communications|software|strategy|jobs?|roles?|positions?|want)\b/i;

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
      /\b(?:find|show|search|looking for|please|give me|me|my|i|want|best|top|great|good|interesting|relevant|opportunit(?:y|ies)|startups?|compan(?:y|ies)|hiring|jobs?|roles?|positions?|openings?|that|there|any|are|is|am|with|and|for|the|a|an|something|someone|anything|somewhere|love|like|enjoy|would|could|can|what|where|how|to be|ideally|preferably|maybe|also|based|have|need|looking|next|which|fits?|just|recently|anywhere|(?:best|highest|well)[- ]paid|paid|small|person|working|to work|(?:to\s+)?do|doing|(?:to\s+)?become|help me|work|as|on|at|in|posted|published|added|new(?!\s+(?:york|jersey|mexico|hampshire|orleans|haven|grad))|since|this|week|today)\b/gi,
      " "
    )
    // "chief of staff" keeps its "of"; a loose one goes. So does the "to" of "I want to ...".
    .replace(/^\s*(?:of|to)\b|\b(?:of|to)\s*(?=$|,)/gi, " ")
    .replace(/\s*,\s*/g, " or ")
    .replace(/\s+/g, " ")
    .replace(/\bor(?: or)+\b/gi, "or")
    .replace(/^\s*(?:or\s+)+|^\s*or\s*$|(?:\s+or)+\s*$/gi, "")
    .trim() || null;
}

function interpretationFor(filters: NaturalLanguageJobFilters, input: string, topic: string | null) {
  const parts = [
    filters.status === "verified_closed" ? "verified closed" : null,
    filters.status === "all" ? "all job states" : null,
    filters.role_family,
    [filters.employment_type, filters.or_employment_type].filter(Boolean).join(" or ") || null,
    filters.remote_status,
    filters.location ? `near ${filters.location}` : null,
    filters.country ? `in ${filters.country === "us" ? "the US" : "Canada"}` : null,
    filters.raised_recently ? "companies that raised money recently" : null,
    filters.company ? `at ${filters.company}` : null,
    filters.stage === "early" ? "Seed and Series A companies" : filters.stage ? `${filters.stage} companies` : null,
    filters.min_pay ? `pay of $${filters.min_pay}K or more a year` : null,
    filters.entry_level ? "for the start of a career" : null,
    filters.max_years !== null ? `at most ${filters.max_years} years of experience` : null,
    filters.posted_since ? `posted since ${filters.posted_since.slice(0, 10)}` : null,
    filters.new_since ? `added since ${filters.new_since.slice(0, 10)}` : null,
    filters.q ? `matching “${filters.q}”` : null,
    topic ? `company field: ${topic}` : null,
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
  let remaining = original.replace(/\b(i)['’]m\b/gi, "$1 am").replace(/\b(i)['’]d\b/gi, "$1 would").replace(/\b(i)['’]ve\b/gi, "$1 have")
    .replace(/([,;.!?])(?:\s?[,;.!?]){3,}/g, "$1").replace(/[,.;]?\s*what (?:can|could|should|would) i do\b.*$/i, "");
  const warnings: string[] = [];
  const filters: NaturalLanguageJobFilters = {
    q: null,
    status: null,
    company: null,
    role_family: null,
    location: null,
    country: null,
    raised_recently: false,
    remote_status: null,
    employment_type: null,
    or_employment_type: null,
    new_since: null,
    posted_since: null,
    stage: null,
    min_pay: null,
    max_years: null,
    entry_level: false,
  };

  const pay = takePay(remaining);
  filters.min_pay = pay.minPay;
  remaining = pay.text;
  if (pay.capped) warnings.push("A highest pay is not a filter here, so it was not used.");
  const years = YEARS.exec(remaining);
  if (years) {
    filters.max_years = Number(years[1]);
    remaining = `${remaining.slice(0, years.index)} ${remaining.slice(years.index + years[0].length)}`;
  }
  const yearsIn = years ? null : YEARS_IN.exec(remaining);
  if (yearsIn) {
    filters.max_years = Number(yearsIn[1]);
    remaining = `${remaining.slice(0, yearsIn.index)} ${remaining.slice(yearsIn.index + yearsIn[0].length)}`;
  }
  const computerScience = /\b(?:cs|computer science)\b/i.test(remaining);
  const withoutLevel = remaining.replace(ENTRY_LEVEL, " ").replace(GRADUATED, " ").replace(FIRST_JOB, " $1 job ");
  filters.entry_level = withoutLevel !== remaining;
  remaining = withoutLevel;
  filters.raised_recently = RAISED.test(remaining);
  remaining = remaining.replace(RAISED, " ");
  if (NOT_REMOTE.test(remaining)) {
    remaining = remaining.replace(NOT_REMOTE, " ");
    warnings.push("“Not remote” is not a filter here, so check the place of each job.");
  }
  const places = takePlaces(remaining);
  filters.location = places.location;
  const inCountry = takeCountry(places.text);
  filters.country = inCountry.country;
  remaining = inCountry.text;
  remaining = remaining.replace(PAST_WORK, " ");
  const move = MOVE_TO.exec(remaining);
  if (move) remaining = new RegExp(`^${INDUSTRY}\\b`, "i").test(move[2]) ? `${move[1]} in ${move[2]}` : move[2];
  remaining = remaining.replace(IN_A_ROLE, " $1 ");

  const status = consumePhrase(remaining, [
    ["closed", "verified_closed"],
    ["open", "verified_open"],
    // "all jobs", but not "talk to clients all day".
    ...(/^(?:(?:please|show|find|list|give|search|me)\s+)*all\b/i.test(remaining) ? [["all", "all"] as const] : []),
  ]);
  filters.status = status.value as NaturalLanguageJobFilters["status"];
  remaining = status.text;

  const arrangement = consumePhrase(remaining, ARRANGEMENTS);
  filters.remote_status = arrangement.value as NaturalLanguageJobFilters["remote_status"];
  remaining = arrangement.text;

  const employment = consumePhrase(remaining, EMPLOYMENT_PHRASES);
  if (employment.value) {
    const second = consumePhrase(employment.text, EMPLOYMENT_PHRASES);
    if (second.value && second.value !== employment.value) {
      filters.or_employment_type = second.value as EmploymentType;
      employment.text = second.text.replace(/^\s*(?:or|and|\/|,)\s+/i, " ").replace(/\s+(?:or|and|\/|,)\s+(?=\s)/i, " ");
    }
  }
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
    // A new job board brings old postings, so "this week" is about the posting date unless the words say "added".
    const since = newSinceForPhrase(relativeDate[1].toLowerCase(), now)?.toISOString() || null;
    if (/^(?:added|new)\b/i.test(relativeDate[0])) filters.new_since = since;
    else filters.posted_since = since;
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

  if (SEASON.test(remaining)) {
    remaining = remaining.replace(SEASON, " ");
    warnings.push("The season is not a filter here, so check the start date in each posting.");
  }

  const stage = STAGE.exec(remaining);
  if (stage) {
    filters.stage = stage[2] ? `Series ${stage[2].toUpperCase()}` : /^pre/i.test(stage[1]) ? "Pre-seed" : "Seed";
    remaining = remaining.slice(0, stage.index) + " " + remaining.slice(stage.index + stage[0].length);
  } else {
    const early = EARLY.exec(remaining);
    if (early) remaining = `${remaining.slice(0, early.index)} ${early[1] || ""}${early[2]}${early[3]} ${remaining.slice(early.index + early[0].length)}`;
    else if (EARLY_ALONE.test(remaining)) remaining = remaining.replace(EARLY_ALONE, " ");
    if (early || EARLY_ALONE.test(original)) filters.stage = "early";
  }

  remaining = remaining.replace(/\s+/g, " ").trim();
  const about = takeTopic(remaining);
  remaining = about.text;

  // "sdr, recruiter or analyst" lists job titles; do not turn one into a family.
  const listsTitles = / or /i.test(` ${cleanResidual(splitDescriptions(remaining).q) || ""} `);
  const role = listsTitles ? { value: null, text: remaining, phrase: null } : consumeRoleFamily(remaining);
  filters.role_family = role.value;
  const split = splitDescriptions(role.text);
  filters.company = split.company;
  // "in healthcare operations" leaves "in healthcare" once the role is read.
  const topic = about.topic || (split.location && new RegExp(`^${INDUSTRY}$`, "i").test(split.location) ? split.location : null);
  if (topic && topic === split.location) split.location = null;
  // "jobs in sales" names the work, not a place.
  const fieldNotPlace = split.location && (JOB_FIELD.test(split.location) || NOT_A_PLACE.test(split.location)) ? split.location : null;
  if (fieldNotPlace) split.q = `${split.q} ${fieldNotPlace}`;
  const guessedLocation = !filters.location && !fieldNotPlace && Boolean(split.location);
  if (guessedLocation) filters.location = split.location;
  filters.q = cleanResidual(split.q);
  let fieldWords: string | null = null;
  if (fieldNotPlace && !filters.role_family) {
    const family = consumeRoleFamily(filters.q || "");
    if (family.value) {
      fieldWords = filters.q;
      filters.role_family = family.value;
      filters.q = cleanResidual(family.text);
    }
  }
  // Boards write "backend engineer" more often than "backend developer".
  if (/^[^,]*\b(?:software|web|back[- ]?end|front[- ]?end|full[- ]?stack|mobile|ios|android|python|java|react)\s+developer$/i.test(filters.q || "") && !/ or /i.test(filters.q!)) {
    filters.q = `${filters.q} or ${filters.q!.replace(/developer$/i, "engineer")}`;
  }
  // "work" alone is not a wish; the word match drops it too.
  if (filters.q && !parseQueryMatch(filters.q).length) filters.q = null;
  // "my first software job", or a computer science degree and no other wish.
  if (/^software$/i.test(filters.q || "") || (computerScience && filters.entry_level && !filters.q && !filters.role_family && !topic)) filters.q = "software engineer";
  // "technology for the construction industry" is about the companies only.
  if (topic && /^(?:technology|tech|software|tools?|apps?|products?|platforms?)$/i.test(filters.q || "")) filters.q = null;
  const onlyIndustry = !topic && filters.q && new RegExp(`^${INDUSTRY}$`, "i").test(filters.q) ? filters.q : null;
  // "a role in product design": the words after "in" are the work.
  const whole = splitDescriptions(remaining);
  const inField = whole.location && NOT_A_PLACE.test(whole.location) ? whole.location : null;
  const rankText = role.value ? cleanResidual(whole.q) || inField || role.phrase : fieldWords || filters.q;
  if (filters.q && filters.q.length < 2) {
    warnings.push(`The remaining search text “${filters.q}” is very short.`);
  }

  return {
    input: original,
    filters,
    rankText,
    wish: filters.q && split.q.replace(/\s+/g, " ").replace(/^[\s,.;]+|[\s,.;]+$/g, ""),
    topic: topic || onlyIndustry,
    guessedLocation,
    interpretation: interpretationFor(filters, original, topic),
    warnings,
  };
}
