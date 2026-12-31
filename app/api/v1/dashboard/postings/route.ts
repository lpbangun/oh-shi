import { apiEnvelope } from "@/lib/data";
import { queryPostings } from "@/lib/home/postings";
import { JobSearchError } from "@/lib/job-search";

export const dynamic = "force-dynamic";

/** Lean, read-only postings list for the home section and /postings. Backed by searchJobs. */
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const page = await queryPostings(params, { days: null, limit: 12 });
    return Response.json({ ...apiEnvelope(page.rows), understood: page.understood ?? null, read: page.read ?? [], no_match: page.noMatch ?? null, without_pay: page.withoutPay ?? null, unstated: page.unstated ?? null, page: { number: page.page, limit: page.limit, total: page.total, next_page: page.nextPage } },
      { headers: { "Cache-Control": "public, max-age=60, s-maxage=300" } });
  } catch (error) {
    if (error instanceof JobSearchError) {
      return Response.json({ error: "invalid_request", message: error.message }, { status: 400 });
    }
    throw error;
  }
}
