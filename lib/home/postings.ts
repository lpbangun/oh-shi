import { ensureDatabase } from "@/lib/data";
import { homeCopy } from "./home-copy";
import { findFullJobs } from "@/lib/agent-answer";
import { env } from "cloudflare:workers";
import { countryMark } from "@/lib/job-normalization";
import { MAX_TEXT, parseJobSearch } from "@/lib/job-search";
import { PAY_UNKNOWN } from "@/lib/pay-range";
import { stageWithYear } from "@/lib/stage-label";
import { placeOptions } from "@/lib/places";
import { lastGood } from "./last-good";
import { providerLabel } from "./company-page";
import { isPostingsSort, windowStartIso, type CompanyOption, type PostingRow, type PostingsFacets, type PostingsPage } from "./postings-shared";

export type PostingsRequest = { params: URLSearchParams; days?: number };

/** Lean list rows from the shared searchJobs contract (no descriptions). */
export async function queryPostings(params: URLSearchParams, defaults: { days: number | null; limit: number }): Promise<PostingsPage> {
  const search = new URLSearchParams();
  const q = params.get("q")?.trim().slice(0, MAX_TEXT);
  if (q) search.set("q", q);
  const family = params.get("role_family")?.trim();
  if (family) search.set("role_family", family);
  const country = params.get("country")?.trim();
  if (country) search.set("country", country);
  if (params.get("remote") === "1") search.set("remote_status", "Remote");
  if (params.get("pay") === "1") search.set("has_pay", "true");
  for (const name of ["location", "company", "sector", "stage", "min_pay", "max_pay"]) {
    const value = params.get(name)?.trim().slice(0, MAX_TEXT);
    if (value) search.set(name, value);
  }
  const myYears = params.get("my_years")?.trim() || "";
  const myYearsSet = /^(?:\d|10)$/.test(myYears);
  if (myYearsSet) search.set("my_years", myYears);
  if (params.get("unstated") === "1") search.set("include_unstated", "true");
  // The normal list holds real openings. "Open to pitches" (kind=pitch) lists
  // the open applications and role pools that the normal list leaves out.
  search.set("posting_kind", params.get("kind") === "pitch" ? "pitch" : "role");
  const status = params.get("status");
  if (status === "closed") search.set("status", "verified_closed");
  else if (status === "all") search.set("status", "all");
  const posted = Number(params.get("posted"));
  if (posted >= 1 && posted <= 3650) search.set("posted_since", windowStartIso(posted));
  const sort = params.get("sort") || "";
  search.set("sort", sort === "best" || (q && !sort) ? "newest_match" : isPostingsSort(sort) ? sort : "listed");
  const days = params.get("days") ? Math.min(3650, Math.max(1, Number(params.get("days")) || 0)) : defaults.days;
  if (days) search.set("new_since", windowStartIso(days));
  const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || defaults.limit));
  search.set("limit", String(limit));
  const page = Math.max(1, Number(params.get("page")) || 1);
  search.set("page", String(page));
  const parsed = parseJobSearch(search, { allowPage: true });
  const found = await findFullJobs(parsed, { sentence: q || null, addCloseMeaning: false });
  const rows: PostingRow[] = found.jobs.map(({ job, whyClose }) => ({
    id: job.id,
    title: job.title,
    company: job.company?.name || "",
    domain: job.company?.domain || "",
    stage: job.company ? stageWithYear(job.company) : "",
    location: job.location,
    country: countryMark(job.location),
    family: job.roleFamily,
    pay: job.compensation === PAY_UNKNOWN ? "" : job.compensation,
    years: job.minYearsExperience ?? null,
    firstSeenAt: job.firstSeenAt,
    companySlug: job.company?.slug || "",
    postedAt: job.publishedAt || null,
    closedAt: job.status === "verified_closed" ? job.closedAt || job.lastSeenAt : null,
    sourceUrl: job.canonicalUrl,
    ...(whyClose ? { whyClose } : {}),
    sourceName: job.provider === "structured" ? "Careers page" : providerLabel(job.provider || job.source),
  }));
  // What the reader set by hand is on the page already.
  const payByHand = Boolean(params.get("min_pay") || params.get("max_pay"));
  const byHand = (name: string) => (/_pay$/.test(name) ? payByHand : /_years$/.test(name) ? myYearsSet : Boolean(params.get(name)));
  const read = q ? found.read.filter(({ name }) => !byHand(name)) : [];
  const facts = [
    found.noMatch || (read.length && read.map(({ label }) => label).join(", ")) || null,
    ...found.warnings,
    found.withoutStage ? found.withoutStage === 1 ? "1 more job fits, but the stage of the company is not known." : `${found.withoutStage.toLocaleString("en-US")} more jobs fit, but the stage of the company is not known.` : null,
  ].filter(Boolean);
  return {
    rows, total: found.total, page, limit, nextPage: page * limit < found.reachable ? page + 1 : null,
    understood: facts.length ? facts.map((fact) => fact!.replace(/\.$/, "")).join(". ") + (found.noMatch ? "." : "") : null,
    read, noMatch: found.noMatch, withoutPay: found.withoutPay, unstated: found.unstated,
  };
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

/** Choices for the place, company and category filters, with open-job counts; about 30 minutes old at most on a busy site. */
export const getPostingsFacets = lastGood(() => homeCopy(env.DB, "facets", readPostingsFacets), 5 * 60_000);
