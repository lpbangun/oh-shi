import type { JobSearchInput } from "./job-search";
import { PAY_UNKNOWN, yearlyTop } from "./pay-range";
import { findPlaces } from "./places";

type JobFacts = {
  location: string; remoteStatus: string; compensation?: string | null; publishedAt?: string | null; minYearsExperience?: number | null;
  company?: { stage?: string | null } | null;
};

/** The rules of the request that this job breaks, from the facts of the job itself. */
export function whyNotFull(job: JobFacts, query: JobSearchInput, unsureField?: string, now = Date.now()) {
  const reasons: string[] = [];
  const place = findPlaces(query.location);
  if (query.location && !(place ? place.some(({ pattern }) => pattern.test(job.location)) : job.location.toLowerCase().includes(query.location.toLowerCase()))) {
    reasons.push(/remote/i.test(`${job.remoteStatus} ${job.location}`) ? `remote (${job.location}), so check that it accepts people in ${query.location}` : `in ${job.location}, not in ${query.location}`);
  }
  const posted = Date.parse(job.publishedAt || "");
  if (query.postedSince && !(posted >= Date.parse(query.postedSince))) {
    reasons.push(Number.isFinite(posted) ? `posted ${Math.floor((now - posted) / 86_400_000)} days ago` : "no posting date");
  }
  if (query.stage) {
    const stage = job.company?.stage || "";
    const asked = /^early$/i.test(query.stage) ? ["seed", "series a"] : [query.stage.toLowerCase()];
    if (!stage || /^(?:not published|unknown)$/i.test(stage)) reasons.push("the stage of the company is not known");
    else if (!asked.includes(stage.toLowerCase())) reasons.push(`the company is at ${stage}`);
  }
  if (query.minPay) {
    if (!job.compensation || job.compensation === PAY_UNKNOWN) reasons.push("the posting states no pay");
    else if ((yearlyTop(job.compensation) || 0) < query.minPay * 1000) reasons.push(`the pay is ${job.compensation}`);
  }
  const years = job.minYearsExperience;
  const most = query.maxYears ?? (query.entryLevel ? 2 : null);
  if (most !== null && typeof years === "number" && years > most) reasons.push(`asks for ${years} years of experience`);
  if (query.remoteStatus && !job.remoteStatus.toLowerCase().startsWith(query.remoteStatus.toLowerCase())) reasons.push(`not marked as ${query.remoteStatus}`);
  if (unsureField) reasons.push(`the company may not work in ${unsureField}`);
  if (!reasons.length) reasons.push(query.entryLevel ? "a more senior title" : "another type of job");
  return reasons.join("; ");
}
