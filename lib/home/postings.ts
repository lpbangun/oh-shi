import { countJobs, ensureDatabase, searchJobs } from "@/lib/data";
import { env } from "cloudflare:workers";
import { countryMark } from "@/lib/job-normalization";
import { JobSearchError, parseJobSearch, type JobSearchInput } from "@/lib/job-search";
import { PAY_UNKNOWN } from "@/lib/pay-range";
import { stageWithYear } from "@/lib/stage-label";
import { placeOptions } from "@/lib/places";
import { lastGood } from "./last-good";
import { providerLabel } from "./company-page";
import { isPostingsSort, windowStartIso, type CompanyOption, type PostingRow, type PostingsFacets, type PostingsPage } from "./postings-shared";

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
      WHERE status='verified_open' AND posting_kind='role' AND first_seen_at >= ? AND first_seen_at <= ?
      GROUP BY role_family ORDER BY n DESC, role_family ASC`).bind(since48, nowIso).all<{ family: string; n: number }>(),
    env.DB.prepare(`SELECT companies.name AS name, COUNT(*) AS n FROM jobs JOIN companies ON companies.id=jobs.company_id
      WHERE jobs.status='verified_open' AND jobs.posting_kind='role' AND jobs.first_seen_at >= ? AND jobs.first_seen_at <= ?
      GROUP BY companies.id ORDER BY n DESC, companies.name ASC LIMIT 3`).bind(since48, nowIso).all<{ name: string; n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status='verified_open' AND posting_kind='role' AND first_seen_at >= ? AND first_seen_at <= ?`)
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
  for (const name of ["location", "company", "sector"]) {
    const value = params.get(name)?.trim();
    if (value) search.set(name, value);
  }
  // The normal list holds real openings. "Open to pitches" (kind=pitch) lists
  // the open applications and role pools that the normal list leaves out.
  search.set("posting_kind", params.get("kind") === "pitch" ? "pitch" : "role");
  const status = params.get("status");
  if (status === "closed") search.set("status", "verified_closed");
  else if (status === "all") search.set("status", "all");
  const posted = Number(params.get("posted"));
  if (posted >= 1 && posted <= 3650) search.set("posted_since", windowStartIso(posted));
  const sort = params.get("sort") || "";
  search.set("sort", isPostingsSort(sort) ? sort : "listed");
  const days = params.get("days") ? Math.min(3650, Math.max(1, Number(params.get("days")) || 0)) : defaults.days;
  if (days) search.set("new_since", windowStartIso(days));
  const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || defaults.limit));
  search.set("limit", String(limit));
  const page = Math.max(1, Number(params.get("page")) || 1);
  search.set("page", String(page));
  const parsed = parseJobSearch(search, { allowPage: true });
  const understood = q ? readAs(parsed, search) : null;
  // A page past the end is an empty page, not an error.
  const result = await searchJobs(parsed).catch(async (error) => {
    if (!(error instanceof JobSearchError)) throw error;
    return { total: await countJobs(parsed), jobs: [], nextOffset: null };
  });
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
    companySlug: job.company?.slug || "",
    postedAt: job.publishedAt || null,
    closedAt: job.status === "verified_closed" ? job.closedAt || job.lastSeenAt : null,
    sourceUrl: job.canonicalUrl,
    sourceName: job.provider === "structured" ? "Careers page" : providerLabel(job.provider || job.source),
  }));
  return { rows, total: result.total, page, limit, nextPage: result.nextOffset === null ? null : page + 1, understood };
}

/**
 * What the search words became, so a reader can see a wrong reading. Null when
 * they stayed plain words. Filters the reader set by hand are left out.
 */
function readAs(parsed: JobSearchInput, asked: URLSearchParams) {
  const countries: Record<string, string> = { us: "in the US", ca: "in Canada" };
  const parts = [
    parsed.status === "verified_closed" && !asked.has("status") ? "closed jobs" : null,
    parsed.roleFamily && !asked.has("role_family") ? `${parsed.roleFamily} jobs` : null,
    parsed.employmentType,
    parsed.remoteStatus && !asked.has("remote_status") ? parsed.remoteStatus : null,
    parsed.location && !asked.has("location") ? `in ${parsed.location}` : null,
    parsed.country && !asked.has("country") ? countries[parsed.country] : null,
    parsed.company && !asked.has("company") ? `at ${parsed.company}` : null,
    parsed.stage ? `${parsed.stage} companies` : null,
    parsed.postedSince && !asked.has("posted_since") ? `posted since ${parsed.postedSince.slice(0, 10)}` : null,
    parsed.visa ? "with visa sponsorship" : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return [...parts, parsed.q ? `with the words “${parsed.q}”` : null].filter(Boolean).join(", ");
}

async function readPostingsFacets(): Promise<PostingsFacets> {
  await ensureDatabase();
  const [locations, companies] = await Promise.all([
    env.DB.prepare(`SELECT location, COUNT(*) AS open FROM jobs WHERE status='verified_open' GROUP BY location`)
      .all<{ location: string; open: number }>(),
    env.DB.prepare(`SELECT c.slug, c.name, c.domain, c.sector, SUM(j.status='verified_open') AS open
      FROM jobs j JOIN companies c ON c.id=j.company_id GROUP BY c.id ORDER BY open DESC, c.name COLLATE NOCASE ASC`)
      .all<CompanyOption & { sector: string }>(),
  ]);
  const sectors = new Map<string, number>();
  for (const row of companies.results) sectors.set(row.sector, (sectors.get(row.sector) || 0) + Number(row.open));
  return {
    places: placeOptions(locations.results),
    companies: companies.results.map(({ slug, name, domain, open }) => ({ slug, name, domain, open: Number(open) })),
    sectors: [...sectors].map(([sector, open]) => ({ sector, open })).filter((row) => row.open > 0)
      // The unknown group goes last, whatever its size.
      .sort((a, b) => Number(a.sector === "Other") - Number(b.sector === "Other") || b.open - a.open),
  };
}

/** Choices for the place, company and category filters, with open-job counts; up to 5 minutes old. */
export const getPostingsFacets = lastGood(readPostingsFacets, 5 * 60_000);
