import { searchJobs } from "./data";
import { parseJobSearch } from "./job-search";
import { compactJob } from "./radar/mcp";

/** How far back an agent's search looks when the request names no period. */
export const AGENT_POSTED_DAYS = 14;

/**
 * One short answer for MCP and for agents that can only open web links: recent
 * postings, best match first, newest first inside that, about 150 tokens each.
 */
export async function answerJobSearch(params: URLSearchParams) {
  const query = parseJobSearch(params, {
    defaultLimit: 10, allowOffset: true, defaultPostedDays: AGENT_POSTED_DAYS, defaultSort: "newest_match",
  });
  const [result, anyAge] = await Promise.all([
    searchJobs(query),
    query.usedDefaultPeriod ? searchJobs({ ...query, postedSince: null, limit: 1, offset: 0 }) : null,
  ]);
  const older = anyAge ? anyAge.total - result.total : 0;
  return {
    total: result.total,
    ...(query.usedDefaultPeriod ? { period: `posted in the last ${AGENT_POSTED_DAYS} days` } : {}),
    ...(older > 0 ? { older_or_undated_jobs: older, to_see_older_jobs: "Send posted_within_days=0" } : {}),
    ...(query.interpretation ? { understood_as: query.interpretation } : {}),
    ...(query.warnings.length ? { warnings: query.warnings } : {}),
    ...(result.unknownExcludedCompanies.length ? { unknown_excluded_companies: result.unknownExcludedCompanies } : {}),
    ...(result.total || older ? {} : { hint: "No open job matches all of this. Use fewer words, or other job titles for the same work." }),
    ...(result.nextOffset === null ? {} : { next_offset: result.nextOffset }),
    jobs: result.jobs.map((job) => compactJob(job)),
  };
}
