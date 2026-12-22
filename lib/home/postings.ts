import { ensureDatabase, searchJobs } from "@/lib/data";
import { env } from "cloudflare:workers";
import { countryMark } from "@/lib/job-normalization";
import { parseJobSearch } from "@/lib/job-search";
import { PAY_UNKNOWN } from "@/lib/pay-range";
import { stageWithYear } from "@/lib/stage-label";
import { windowStartIso, type PostingRow, type PostingsPage } from "./postings-shared";

/**
 * "New" means first_seen_at, the same column behind jobsAddedLast24Hours and
 * the new_since search filter, so counts here match the list below them.
 */
export async function getPostingsOverview(now = new Date()) {
  await ensureDatabase();
  const since48 = new Date(now.valueOf() - 48 * 3_600_000).toISOString();
  const since7 = new Date(now.valueOf() - 7 * 86_400_000).toISOString();
  const nowIso = now.toISOString();
  const [families, companies, week, checked] = await Promise.all([
    env.DB.prepare(`SELECT role_family AS family, COUNT(*) AS n FROM jobs
      WHERE status='verified_open' AND first_seen_at >= ? AND first_seen_at <= ?
      GROUP BY role_family ORDER BY n DESC, role_family ASC`).bind(since48, nowIso).all<{ family: string; n: number }>(),
    env.DB.prepare(`SELECT companies.name AS name, COUNT(*) AS n FROM jobs JOIN companies ON companies.id=jobs.company_id
      WHERE jobs.status='verified_open' AND jobs.first_seen_at >= ? AND jobs.first_seen_at <= ?
      GROUP BY companies.id ORDER BY n DESC, companies.name ASC LIMIT 3`).bind(since48, nowIso).all<{ name: string; n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status='verified_open' AND first_seen_at >= ? AND first_seen_at <= ?`)
      .bind(since7, nowIso).first<{ n: number }>(),
    env.DB.prepare(`SELECT COALESCE(MAX(last_successful_at), (SELECT MAX(last_verified_at) FROM jobs)) AS at FROM company_sources WHERE enabled=1 AND discovery_status='active'`)
      .first<{ at: string | null }>(),
  ]);
  const familyRows = families.results.map((r) => ({ family: r.family || "Other", n: Number(r.n) }));
  return {
    last48: familyRows.reduce((sum, r) => sum + r.n, 0),
    families: familyRows,
    topCompanies: companies.results.map((r) => ({ name: r.name, n: Number(r.n) })),
    last7: Number(week?.n || 0),
    checkedAt: checked?.at || null,
  };
}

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
