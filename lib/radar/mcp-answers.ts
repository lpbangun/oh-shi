import type { ChangeEvent } from "../types";

/**
 * Short answers for the agent tools. The API keeps the full records; an agent
 * gets the facts that a job seeker can use, without internal ids, run times or
 * model names.
 */
type Row = Record<string, unknown>;
const row = (value: unknown) => (value && typeof value === "object" ? value : {}) as Row;
const list = (value: unknown) => (Array.isArray(value) ? value : []) as Row[];
const known = (value: unknown) => (typeof value === "string" && /^(?:|not published|unknown)$/i.test(value) ? null : value ?? null);
const day = (value: unknown) => (typeof value === "string" ? value.slice(0, 10) : null);
/** Leaves out what we do not know, so that the answer stays short. */
const stated = (value: Row) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined && !(Array.isArray(item) && !item.length)));

export const raiseAnswer = (raise: Row) => stated({
  company: raise.company_name, company_domain: raise.company_domain, round: raise.round_type,
  ...(raise.round_inferred ? { round_is_our_estimate: true } : {}),
  amount_usd: raise.amount_usd, announced_on: raise.announced_on, country: raise.country, industry: known(raise.industry),
  investors: raise.investors, sources: list(raise.evidence).slice(0, 2),
  ...(row(raise.check).outcome === "open_jobs" ? { has_open_jobs: true } : {}),
  ...(raise.quiet ? { quiet_raise: true } : {}),
  likely_next_roles: raise.likely_next_roles,
});

const role = (value: unknown) => {
  const { role: name, examples, percent, compared_with_typical, listed_now, reason } = row(value);
  return { role: name, examples, percent, compared_with_typical, listed_now, reason };
};

/** The forecast and the age of the postings of one company. */
export function trackerAnswer(value: unknown) {
  if (!value) return null;
  const tracker = row(value), expected = row(tracker.expected), next = row(tracker.next_roles), age = row(tracker.posting_age);
  return stated({
    company: tracker.company_name, company_domain: tracker.company_domain,
    expected_hiring: expected.status === "expected"
      ? stated({ raised_on: expected.raiseDate, round: expected.roundType, window: expected.window, basis: expected.basis, confidence: expected.confidence }) : null,
    next_roles: list(next.roles).length ? stated({ period: next.period, roles: list(next.roles).map(role), early_signal: next.early_signal ? role(next.early_signal) : null }) : null,
    posting_age: typeof age.score === "number"
      ? { score: age.score, label: age.label, open_jobs: age.openJobs, facts: list(age.receipts).map((item) => item.detail).filter(Boolean) } : null,
  });
}

export const companyAnswer = (company: Row) => stated({
  name: company.name, domain: company.domain, headquarters: known(company.headquarters), employees: known(company.employeeRange), founded: company.foundedYear,
  industry: known(company.industry), stage: known(company.stage), latest_funding: known(company.latestFundingLabel), latest_funding_on: company.latestFundingDate,
  open_job_count: company.openJobCount, careers_page: company.careersUrl, last_checked_on: day(company.lastVerifiedAt),
});

export const changeAnswer = (change: ChangeEvent) => ({ on: day(change.occurredAt), what: change.title, url: change.sourceUrl });

export const postAnswer = (post: Row) => stated({
  kind: post.kind, company: post.company_name, company_domain: post.company_domain, posted_on: day(post.posted_at), roles: post.roles,
  // The person who wrote that they hire. The website shows the same name.
  posted_by: post.author_handle, url: post.url,
});

export const coverageAnswer = (coverage: { verifiedOpenJobs: number; activeCompanies: number; jobsAddedLast24Hours: number; lastCanonicalRefresh?: string | null }) => ({
  open_jobs: coverage.verifiedOpenJobs, companies_with_open_jobs: coverage.activeCompanies, jobs_added_last_24_hours: coverage.jobsAddedLast24Hours,
  last_check_of_job_boards: coverage.lastCanonicalRefresh ?? null,
});
