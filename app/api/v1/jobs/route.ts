import { findFullJobs } from "@/lib/agent-answer";
import { apiEnvelope, countJobs, searchJobs } from "@/lib/data";
import { JOB_SEARCH_PARAMETERS, JobSearchError, parseJobSearch } from "@/lib/job-search";
import { conditionalJsonResponse } from "@/lib/conditional-cache";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const changeFeedStart = new Date().toISOString();
    const params = new URL(request.url).searchParams;
    for (const name of params.keys()) {
      if (!JOB_SEARCH_PARAMETERS.has(name) || ["view", "page"].includes(name)) {
        throw new JobSearchError(`Unknown job parameter "${name}".`);
      }
    }
    // With search words this gives the same answer as the website: when nothing fits, it says so and gives the closest jobs.
    const sentence = params.get("q")?.trim();
    const query = parseJobSearch(params, { defaultLimit: 100, allowOffset: true, ...(sentence ? { defaultSort: "newest_match" as const } : {}) });
    const found = sentence ? await findFullJobs(query, { sentence, addCloseMeaning: false }) : null;
    let all = null;
    let unstated: number | null = found?.unstated ?? null;
    if (!found) {
      const asksUnstated = !query.includeUnstated && (query.myYears !== null || Boolean(query.minPay || query.maxPay));
      const [result, hidden] = await Promise.all([
        searchJobs(query),
        asksUnstated ? countJobs({ ...query, unstatedOnly: "any" }) : Promise.resolve(null),
      ]);
      all = result;
      unstated = hidden;
    }
    const jobs = found ? found.jobs.map(({ job, whyClose }) => (whyClose ? { ...job, why_not_a_full_match: whyClose } : job)) : all!.jobs;
    const next = query.offset + jobs.length;
    const result = all || {
      jobs, total: found!.total, limit: query.limit, offset: query.offset,
      nextOffset: !found!.noMatch && next < found!.reachable ? next : null,
      unknownExcludedCompanies: query.excludeCompanies.length ? (await searchJobs({ ...query, limit: 1, offset: 0 })).unknownExcludedCompanies : [],
    };
    const payload = {
      ...apiEnvelope(result.jobs),
      applied_filters: query,
      ...(found ? { no_match: found.noMatch, understood_as: found.read.map(({ label }) => label).join(" · ") || null } : {}),
      unstated: unstated ?? null,
      ...(result.unknownExcludedCompanies.length ? { unknown_excluded_companies: result.unknownExcludedCompanies } : {}),
      page: {
        limit: result.limit,
        offset: result.offset,
        returned: result.jobs.length,
        total: result.total,
        next_cursor: result.nextOffset === null ? null : `v2.jobs.${result.nextOffset}`,
      },
      incremental: {
        after: changeFeedStart,
        changes_url: `/api/v1/changes?after=${encodeURIComponent(changeFeedStart)}`,
        instruction: "Process every job event, refresh /api/v1/jobs/:id, then re-evaluate the search filters.",
      },
    };
    return conditionalJsonResponse(request, payload, {
      cacheControl: "public, max-age=180, s-maxage=600",
      validator: JSON.stringify({ query, jobs: result.jobs, total: result.total, noMatch: found?.noMatch, unstated }),
    });
  } catch (error) {
    if (error instanceof JobSearchError) {
      return Response.json({ error: "invalid_request", message: error.message }, { status: 400 });
    }
    throw error;
  }
}
