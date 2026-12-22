import { searchJobs } from "@/lib/data";
import { countryMark } from "@/lib/job-normalization";
import { parseJobSearch } from "@/lib/job-search";
import { PAY_UNKNOWN } from "@/lib/pay-range";
import { stageWithYear } from "@/lib/stage-label";
import { windowStartIso, type PostingRow, type PostingsPage } from "./postings-shared";

export type PostingsRequest = { params: URLSearchParams; days?: number };

/** Lean list rows from the shared searchJobs contract (no descriptions). */
export async function queryPostings(params: URLSearchParams, defaults: { days: number | null; limit: number }): Promise<PostingsPage> {
  const search = new URLSearchParams();
  const q = params.get("q")?.trim();
  if (q) search.set("q", q);
  const family = params.get("role_family")?.trim();
  if (family) search.set("role_family", family);
  const country = params.get("country")?.trim();
  if (country) search.set("country", country);
  if (params.get("remote") === "1") search.set("remote_status", "Remote");
  if (params.get("pay") === "1") search.set("has_pay", "true");
  const sort = params.get("sort") === "listed_oldest" ? "listed_oldest" : "listed";
  search.set("sort", sort);
  const days = params.get("days") ? Math.min(3650, Math.max(1, Number(params.get("days")) || 0)) : defaults.days;
  if (days) search.set("new_since", windowStartIso(days));
  const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || defaults.limit));
  search.set("limit", String(limit));
  const page = Math.max(1, Number(params.get("page")) || 1);
  search.set("page", String(page));
  const parsed = parseJobSearch(search, { allowPage: true });
  // A page past the end is an empty page, not an error.
  const probe = await searchJobs({ ...parsed, offset: 0, limit: 1 });
  if (parsed.offset >= probe.total) return { rows: [], total: probe.total, page, limit, nextPage: null };
  const result = await searchJobs(parsed);
  const rows: PostingRow[] = result.jobs.map((job) => ({
    id: job.id,
    title: job.title,
    company: job.company?.name || "",
    domain: job.company?.domain || "",
    stage: job.company ? stageWithYear(job.company) : "",
    location: job.location,
    country: countryMark(job.location),
    family: job.roleFamily,
    pay: job.compensation === PAY_UNKNOWN ? "" : job.compensation,
    firstSeenAt: job.firstSeenAt,
  }));
  return { rows, total: result.total, page, limit, nextPage: result.nextOffset === null ? null : page + 1 };
}
