import { env } from "cloudflare:workers";
import { getCompanyList } from "@/lib/home/company-list";
import { allJobs } from "@/lib/home/home-lists";
import { getLookOut } from "@/lib/home/look-out";
import { LISTS } from "@/lib/home/look-out-lists";
import { getNewPostings } from "@/lib/home/new-postings";

export const dynamic = "force-dynamic";

/** The full lists of the home page: /home-lists/jobs, /home-lists/companies, and the three lists of "What to Look Out For". Same saved copy as the page. */
export async function GET(_request: Request, { params }: { params: Promise<{ list: string }> }) {
  const { list } = await params;
  const lookOut = LISTS.find((name) => name === list);
  if (!lookOut && list !== "jobs" && list !== "companies") return Response.json({ error: "No such list." }, { status: 404 });
  try {
    const rows = lookOut ? (await getLookOut())?.lists[lookOut] ?? [] : list === "jobs" ? allJobs((await getNewPostings(env.DB)).week) : await getCompanyList(env.DB);
    return Response.json(rows, { headers: { "Cache-Control": "public, max-age=300" } });
  } catch (error) {
    console.error(`home list ${list} failed`, error);
    return Response.json({ error: "The list is not available now." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
