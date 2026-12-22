import { env } from "cloudflare:workers";
import { planJobSearch, searchJobs } from "./data";
import { parseJobSearch, type JobSearchInput } from "./job-search";
import { meaningModel, searchByMeaning } from "./meaning-search";
import { pastH1b } from "./h1b";
import { compactJob } from "./radar/mcp";

/** How far back an agent's search looks when the request names no period. */
export const AGENT_POSTED_DAYS = 14;

const PARSE_OPTIONS = {
  defaultLimit: 10, allowOffset: true, defaultPostedDays: AGENT_POSTED_DAYS, defaultSort: "newest_match",
} as const;

/**
 * The exact limits of a request without its wish: its filters, plus what q says
 * about work type, dates and visa. `named` adds the company, place and stage read
 * from q; that reading can be wrong ("work in climate" is not a place).
 */
function exactLimits(params: URLSearchParams, query: JobSearchInput) {
  const withoutWish = new URLSearchParams(params);
  withoutWish.delete("q");
  const filters: JobSearchInput = {
    ...parseJobSearch(withoutWish, PARSE_OPTIONS),
    status: query.status, country: query.country, remoteStatus: query.remoteStatus,
    employmentType: query.employmentType, visa: query.visa, newSince: query.newSince, postedSince: query.postedSince,
  };
  const named = { ...filters, company: query.company, location: query.location, stage: query.stage };
  const read = (["company", "location", "stage"] as const).filter((name) => named[name] !== filters[name]);
  return { filters, named, read };
}

async function searchWithMeaning(params: URLSearchParams, query: JobSearchInput) {
  const wish = params.get("q")?.trim();
  const model = meaningModel(env);
  // Only for the default order; "newest" or "highest pay" is kept as asked.
  if (!wish || !model || query.sort !== "newest_match") return null;
  const { filters, named, read } = exactLimits(params, query);
  // A name that fits no job of any date was misread, or we do not have it: say so and go on without it.
  const misread = read.length > 0 &&
    !(await searchJobs({ ...named, postedSince: null, newSince: null, limit: 1, offset: 0 })).total;
  // "Remote jobs in Toronto" has no wish left to rank; the word search answers it exactly.
  if (!query.rankText && !misread) return null;
  const mixed = await searchByMeaning({
    database: env.DB, model, wish, words: query, limits: misread ? filters : named, plan: planJobSearch,
  });
  if (!mixed) return null;
  const page = mixed.slice(query.offset, query.offset + query.limit);
  const matchedBy = new Map(page.map((job) => [job.id, job.matchedBy]));
  const order = new Map(page.map((job, index) => [job.id, index]));
  const [words, found] = await Promise.all([
    searchJobs({ ...query, limit: 1, offset: 0 }),
    searchJobs({ ...filters, jobIds: page.map((job) => job.id), offset: 0, limit: Math.max(1, page.length) }),
  ]);
  return {
    total: words.total,
    notApplied: misread ? read.map((name) => `${name} "${named[name]}"`).join(", ") : null,
    unknownExcludedCompanies: words.unknownExcludedCompanies,
    nextOffset: query.offset + page.length < mixed.length ? query.offset + page.length : null,
    jobs: found.jobs.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
      .map((job) => ({ ...compactJob(job), matched_by: matchedBy.get(job.id) })),
  };
}

/**
 * One short answer for MCP and for agents that can only open web links: recent
 * postings, best match first, newest first inside that, about 150 tokens each.
 */
export async function answerJobSearch(params: URLSearchParams) {
  const query = parseJobSearch(params, PARSE_OPTIONS);
  const [mixed, anyAge] = await Promise.all([
    searchWithMeaning(params, query),
    query.usedDefaultPeriod ? searchJobs({ ...query, postedSince: null, limit: 1, offset: 0 }) : null,
  ]);
  const words = mixed ? null : await searchJobs(query);
  const result = mixed || { ...words!, jobs: words!.jobs.map((job) => compactJob(job)) };
  const h1b = await pastH1b(env.DB, result.jobs.flatMap((job) => job.company_domain || []));
  const warnings = [
    ...query.warnings,
    ...(mixed?.notApplied ? [`No open job here has ${mixed.notApplied}, so these results do not use it. If you meant it as a limit, tell the person that we have none.`] : []),
  ];
  const older = anyAge ? anyAge.total - result.total : 0;
  return {
    total: result.total,
    ...(query.usedDefaultPeriod ? { period: `posted in the last ${AGENT_POSTED_DAYS} days` } : {}),
    ...(older > 0 ? { older_or_undated_jobs: older, to_see_older_jobs: "Send posted_within_days=0" } : {}),
    ...(query.interpretation ? { understood_as: query.interpretation } : {}),
    ...(mixed ? { note: "total counts the jobs that match the words of q. A job with matched_by=meaning is extra: its posting is about something close to q, so check that it fits before you show it." } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(result.unknownExcludedCompanies.length ? { unknown_excluded_companies: result.unknownExcludedCompanies } : {}),
    ...(result.jobs.length || older ? {} : { hint: "No open job matches all of this. Use fewer words, or other job titles for the same work." }),
    ...(result.nextOffset === null ? {} : { next_offset: result.nextOffset }),
    jobs: h1b ? result.jobs.map((job) => ({ ...job, company_past_h1b: job.company_domain ? h1b(job.company_domain) : null })) : result.jobs,
  };
}
