import { answerJobSearch } from "@/lib/agent-answer";
import { findPage } from "@/lib/agent-pages";
import { conditionalResponse } from "@/lib/conditional-cache";
import { siteOrigin } from "@/lib/connect-agent";
import { JOB_SEARCH_PARAMETERS, JobSearchError } from "@/lib/job-search";

export const dynamic = "force-dynamic";

const contentType = "text/plain; charset=utf-8";

/** The job search as plain text with ready links, for agents that can only open web pages. */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const origin = siteOrigin(request.url);
  try {
    for (const name of searchParams.keys()) {
      if (!JOB_SEARCH_PARAMETERS.has(name) || ["view", "page", "cursor"].includes(name)) throw new JobSearchError(`Unknown rule "${name}".`);
    }
    const body = findPage(origin, searchParams, await answerJobSearch(searchParams));
    return conditionalResponse(request, body, { contentType, cacheControl: "public, max-age=180, s-maxage=600", validator: body });
  } catch (error) {
    if (!(error instanceof JobSearchError)) throw error;
    return new Response(`${error.message}\nHow to search: ${origin}/skill.md\n`, { status: 400, headers: { "Content-Type": contentType } });
  }
}
