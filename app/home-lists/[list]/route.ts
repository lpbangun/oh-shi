import { env } from "cloudflare:workers";
import { getCompanyList } from "@/lib/home/company-list";
import { allJobs } from "@/lib/home/home-lists";
import { getNewPostings } from "@/lib/home/new-postings";

export const dynamic = "force-dynamic";

/** The full lists of the home page: /home-lists/jobs and /home-lists/companies. Same saved copy as the page. */
export async function GET(_request: Request, { params }: { params: Promise<{ list: string }> }) {
  const { list } = await params;
  if (list !== "jobs" && list !== "companies") return Response.json({ error: "No such list." }, { status: 404 });
  try {
    const rows = list === "jobs" ? allJobs((await getNewPostings(env.DB)).week, Date.now()) : await getCompanyList(env.DB);
    return Response.json(rows, { headers: { "Cache-Control": "public, max-age=300" } });
  } catch (error) {
    console.error(`home list ${list} failed`, error);
    return Response.json({ error: "The list is not available now." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
