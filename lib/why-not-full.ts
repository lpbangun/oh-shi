import { holdsTitle, normalizeWords } from "./job-query-match";
import { locationCountries } from "./job-normalization";
import { SENIOR_TITLE_WORDS, type JobSearchInput } from "./job-search";
import { PAY_UNKNOWN, yearlyTop } from "./pay-range";
import { findPlaces } from "./places";
import { START_YEARS, yearsThatFit } from "./my-years";

const SENIOR_TITLE = new RegExp(`\\b(?:${SENIOR_TITLE_WORDS.join("|")})\\b`);

/** The bottom of a pay label in dollars a year, as annualPaySql reads it: hourly and Canadian dollars converted. */
function yearlyLow(label: string): number | null {
  const value = label.trim();
  if (!/^(?:CA)?\$/.test(value) || !/[0-9]K|[0-9],[0-9]{3}|\/(?:hr|day|wk|mo)\b|hourly/i.test(value)) return null;
  const match = /([\d,]+(?:\.\d+)?)(K?)/.exec(value);
  if (!match) return null;
  const amount = Number(match[1].replace(/,/g, "")) * (match[2] ? 1_000 : 1);
  if (!(amount > 0)) return null;
  const unit = value.match(/\/(?:hr|day|wk|mo)\b|\bhourly\b/i)?.[0].toLowerCase();
  const perYear = !unit ? 1 : /hourly/.test(unit) ? 2_080 : { "/hr": 2_080, "/day": 260, "/wk": 52, "/mo": 12 }[unit] ?? 1;
  return Math.round(amount * perYear * (/^CA\$/i.test(value) ? 0.72 : 1));
}

type JobFacts = {
  location: string; remoteStatus: string; compensation?: string | null; publishedAt?: string | null; minYearsExperience?: number | null;
  company?: { stage?: string | null; latestFundingDate?: string | null } | null;
  title?: string;
  employmentType?: string | null;
};

/** The rules of the request that this job breaks, from the facts of the job itself. */
export function whyNotFull(job: JobFacts, query: JobSearchInput, { unsureField, similarWork, now = Date.now() }: { unsureField?: string; similarWork?: boolean; now?: number } = {}) {
  const reasons: string[] = [];
  const place = findPlaces(query.location);
  const asked = query.location?.replace(/\s+or\s+remote$/i, "");
  if (query.location && !(place ? place.some(({ pattern }) => pattern.test(job.location)) : job.location.toLowerCase().includes(query.location.toLowerCase()))) {
    reasons.push(/remote/i.test(`${job.remoteStatus} ${job.location}`) ? `remote (${job.location}), so check that it accepts people in ${asked}` : `in ${job.location}, not in ${asked}`);
  }
  if (query.country && query.country !== "not_stated" && !query.location && !locationCountries(job.location).has(query.country)) {
    reasons.push(`the place is “${job.location}”, so check that it is in ${query.country === "us" ? "the US" : "Canada"}`);
  }
  const posted = Date.parse(job.publishedAt || "");
  if (query.postedSince && !(posted >= Date.parse(query.postedSince))) {
    reasons.push(Number.isFinite(posted) ? `posted ${Math.floor((now - posted) / 86_400_000)} days ago` : "no posting date");
  }
  if (query.stage) {
    const stage = job.company?.stage || "";
    const stages = /^early$/i.test(query.stage) ? ["seed", "series a"] : [query.stage.toLowerCase()];
    if (!stage || /^(?:not published|unknown)$/i.test(stage)) reasons.push("the stage of the company is not known");
    else if (!stages.includes(stage.toLowerCase())) reasons.push(`the company is at ${stage}`);
  }
  if (query.raisedSince && !((job.company?.latestFundingDate || "") >= query.raisedSince)) reasons.push("we know of no recent raise by the company");
  if (query.minPay || query.maxPay) {
    if (!job.compensation || job.compensation === PAY_UNKNOWN) {
      if (!query.includeUnstated) reasons.push("the posting states no pay");
    } else {
      const low = yearlyLow(job.compensation);
      const belowMin = Boolean(query.minPay) && (yearlyTop(job.compensation) || 0) < query.minPay! * 1000;
      const aboveMax = Boolean(query.maxPay) && (low === null || low > query.maxPay! * 1000);
      if (belowMin || aboveMax) reasons.push(`the pay is ${job.compensation}`);
    }
  }
  const years = job.minYearsExperience;
  const earlyYears = query.myYears !== null && query.myYears <= START_YEARS;
  let seniorNoYears = false;
  if (query.myYears !== null) {
    if (typeof years !== "number") {
      if (!query.includeUnstated) reasons.push("the posting states no years of experience");
      if (earlyYears && SENIOR_TITLE.test(normalizeWords(job.title || ""))) {
        reasons.push("a more senior title");
        seniorNoYears = true;
      }
    } else {
      const { from, to } = yearsThatFit(query.myYears);
      if (to !== null && years > to) reasons.push(`asks for ${years} ${years === 1 ? "year" : "years"} of experience`);
      else if (years < from) reasons.push(`asks for only ${years} ${years === 1 ? "year" : "years"} of experience`);
    }
  }
  const most = query.maxYears ?? (query.entryLevel ? 2 : null);
  if (most !== null && typeof years === "number" && years > most) reasons.push(`asks for ${years} years of experience`);
  if (query.remoteStatus && !job.remoteStatus.toLowerCase().startsWith(query.remoteStatus.toLowerCase())) reasons.push(`not marked as ${query.remoteStatus}`);
  const types = [query.employmentType, query.orEmploymentType].filter((type) => type != null);
  // The same places that the search reads: the field of the job board, then the title.
  const stated = ` ${normalizeWords(job.employmentType || "")} ${normalizeWords(job.title || "")} `.replaceAll(" parttime ", " part time ");
  if (types.length && !types.some((type) => stated.includes(` ${type === "Internship" ? "intern" : type.toLowerCase().replace("-", " ")}`))) {
    reasons.push(`not marked as ${types.join(" or ")}`);
  }
  if (query.entryLevel && !seniorNoYears && SENIOR_TITLE.test(normalizeWords(job.title || ""))) reasons.push("a more senior title");
  if (unsureField) reasons.push(`the company may not work in ${unsureField}`);
  if (!reasons.length || (similarWork && !(query.q && holdsTitle(job.title || "", [query.q])))) reasons.push("similar work with another title");
  return reasons.join("; ");
}
