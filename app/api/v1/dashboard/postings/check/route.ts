import { env } from "cloudflare:workers";
import { searchJobs } from "@/lib/data";
import { worthChecking } from "@/lib/home/postings-shared";
import { parseJobSearch } from "@/lib/job-search";
import { findMisfits, MAX_CHECKED_JOBS, visitorMayCheck } from "@/lib/search-check";

export const dynamic = "force-dynamic";

/**
 * Which jobs on the page do not fit the sentence? Body: {"q": "...", "ids": [...]}.
 * The page asks this after it shows the list, and only from a browser: robots
 * that read the page cost nothing. {"checked": false} means "show the list as it is".
 */
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const body = await request.json().catch(() => null) as { q?: unknown; ids?: unknown } | null;
  const q = typeof body?.q === "string" ? body.q.trim() : "";
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === "string" && id.length <= 200) : [];
  if (!worthChecking(q) || q.length > 300 || !ids.length || ids.length > MAX_CHECKED_JOBS) {
    return Response.json({ error: "invalid_request", message: `Send q (3 words to 300 characters) and 1 to ${MAX_CHECKED_JOBS} ids.` }, { status: 400, headers });
  }
  if (!visitorMayCheck(request.headers.get("cf-connecting-ip") || "unknown")) return Response.json({ checked: false, misfits: [] }, { headers });
  try {
    const { jobs } = await searchJobs({ ...parseJobSearch(new URLSearchParams({ status: "all" })), jobIds: ids, limit: ids.length });
    const misfits = await findMisfits({ database: env.DB, env: env as unknown as Record<string, string | undefined> }, q, jobs);
    return Response.json({ checked: misfits !== null, misfits: misfits || [] }, { headers });
  } catch (error) {
    console.error("The search check failed.", error);
    return Response.json({ checked: false, misfits: [] }, { headers });
  }
}
