/**
 * Turns raw context (companies, jobs, raises, headcount) into one tracker
 * snapshot per company. Pure, so the runner and the evals share it.
 */
import { roundTypeFromText, type RoundType } from "./raises";
import type { Role } from "./roles";
import { findLinkedInReposts, type LinkedInRepost, type LinkedInRepostRow } from "./reposts";
import {
  buildTimingModel, expectedTracker, ghostTracker, predictRoles,
  type GhostJob, type HeadcountPoint, type RoleObservation, type TimingObservation,
} from "./trackers";

export const TRACKER_MODEL_VERSION = "trackers-2026-12-10";
const DAY = 86_400_000;

export type ContextCompany = {
  id: string; name: string; domain: string; industry: string; sector: string; stage: string;
  latestFundingLabel: string; latestFundingDate: string | null; openJobCount: number;
  description?: string;
};
export type ContextJob = {
  id: string; companyDomain: string; title: string; status: string;
  firstSeenAt: string; publishedAt: string | null; closedAt: string | null; url: string;
};
export type ContextRaise = { companyDomain: string | null; roundType: RoundType; announcedOn: string; industry: string | null };

function postedAt(job: ContextJob) {
  const published = job.publishedAt ? Date.parse(job.publishedAt) : NaN;
  return Number.isFinite(published) ? published : Date.parse(job.firstSeenAt);
}

/** Latest raise per company: radar raises first, then the company's own funding fields. */
export function latestRaises(companies: ContextCompany[], raises: ContextRaise[]) {
  const latest = new Map<string, { announcedOn: string; roundType: RoundType }>();
  for (const raise of raises) {
    if (!raise.companyDomain) continue;
    const current = latest.get(raise.companyDomain);
    if (!current || raise.announcedOn > current.announcedOn) latest.set(raise.companyDomain, { announcedOn: raise.announcedOn, roundType: raise.roundType });
  }
  for (const company of companies) {
    if (!company.latestFundingDate || latest.has(company.domain)) continue;
    const day = company.latestFundingDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    latest.set(company.domain, { announcedOn: day, roundType: roundTypeFromText(`${company.latestFundingLabel} ${company.stage}`) });
  }
  return latest;
}

export function computeTrackers(input: {
  companies: ContextCompany[];
  jobs: ContextJob[];
  raises: ContextRaise[];
  headcount: Array<{ companyDomain: string; observedOn: string; employeeCount: number }>;
  roles: Map<string, Role>; // title -> role
  /** Optional LinkedIn posting history; feeds the ghost tracker's repost component. */
  linkedin?: LinkedInRepostRow[];
  now: Date;
}) {
  const linkedinByCompany = new Map<string, LinkedInRepost[]>();
  for (const item of findLinkedInReposts(input.linkedin || [], input.now)) linkedinByCompany.set(item.companyDomain, [...(linkedinByCompany.get(item.companyDomain) || []), item]);
  const jobsByCompany = new Map<string, ContextJob[]>();
  for (const job of input.jobs) jobsByCompany.set(job.companyDomain, [...(jobsByCompany.get(job.companyDomain) || []), job]);
  const headcountByCompany = new Map<string, HeadcountPoint[]>();
  for (const point of input.headcount) headcountByCompany.set(point.companyDomain, [...(headcountByCompany.get(point.companyDomain) || []), point]);
  const raiseByCompany = latestRaises(input.companies, input.raises);

  // Learn timing and role mix from companies whose board we tracked before the raise.
  const timing: TimingObservation[] = [];
  const roleRows: RoleObservation[] = [];
  for (const company of input.companies) {
    const raise = raiseByCompany.get(company.domain);
    const jobs = jobsByCompany.get(company.domain) || [];
    if (!raise || !jobs.length) continue;
    const raisedAt = Date.parse(`${raise.announcedOn}T00:00:00Z`);
    const after = jobs.filter((job) => postedAt(job) >= raisedAt && postedAt(job) - raisedAt <= 365 * DAY)
      .sort((a, b) => postedAt(a) - postedAt(b));
    const trackedBefore = jobs.some((job) => Date.parse(job.firstSeenAt) < raisedAt) || jobs.some((job) => job.publishedAt);
    if (after.length && trackedBefore) {
      timing.push({ industry: company.industry, roundType: raise.roundType, days: (postedAt(after[0]) - raisedAt) / DAY });
    }
    for (const job of after.filter((item) => postedAt(item) - raisedAt <= 120 * DAY)) {
      roleRows.push({ industry: company.industry, roundType: raise.roundType, role: input.roles.get(job.title) || "Other" });
    }
  }
  const model = buildTimingModel(timing);

  return input.companies.map((company) => {
    const raise = raiseByCompany.get(company.domain) || null;
    const jobs = jobsByCompany.get(company.domain) || [];
    const raisedAt = raise ? Date.parse(`${raise.announcedOn}T00:00:00Z`) : NaN;
    const firstAfter = raise ? jobs.map(postedAt).filter((time) => time >= raisedAt).sort((a, b) => a - b)[0] : undefined;
    const expected = expectedTracker({
      raise,
      industry: company.industry,
      firstPostingAfterRaise: firstAfter ? new Date(firstAfter).toISOString() : null,
      now: input.now,
      model,
    });
    const roles = raise ? predictRoles(roleRows, company.industry, raise.roundType) : { basis: "none", sampleSize: 0, roles: [] };
    const ghostJobs: GhostJob[] = jobs.map((job) => ({
      id: job.id, title: job.title, url: job.url,
      status: job.status === "verified_open" || job.status === "open" ? "open" : "closed",
      firstSeenAt: new Date(postedAt(job)).toISOString(), closedAt: job.closedAt,
    }));
    const ghost = ghostTracker(ghostJobs, headcountByCompany.get(company.domain) || [], input.now, linkedinByCompany.get(company.domain) || []);
    return {
      companyDomain: company.domain,
      companyName: company.name,
      modelVersion: TRACKER_MODEL_VERSION,
      expected,
      roles,
      ghost,
    };
  });
}
