/**
 * LinkedIn postings (crawl4ai via Treg, $0.00045 a call with rows) and exact
 * headcount (ScrapeCreators via Treg, $0.00188, returns employeeCount).
 *
 * LinkedIn postings are labelled "via LinkedIn" and never verify an opening.
 * They are only searched for companies with no canonical board found, which
 * keeps the call count low and fills the gap where it matters.
 */
import { completeJson, type LlmDeps } from "./llm";
import { normalizeCompanyName } from "./raises";
import { repostKey } from "./reposts";

export type LinkedInPosting = {
  jobId: string;
  companyName: string;
  title: string;
  location: string;
  postedOn: string | null;
  /** LinkedIn shows "Reposted 2 weeks ago" on the card when the employer reposted. */
  reposted?: boolean;
  url: string;
};

export const isRepostedText = (text: unknown) => typeof text === "string" && /\breposted\b/i.test(text);

export function parseLinkedInJobs(payload: unknown): LinkedInPosting[] {
  const rows = (payload as { rows?: Array<Record<string, unknown>> })?.rows || [];
  const out: LinkedInPosting[] = [];
  for (const row of rows) {
    const jobId = String(row.job_id || "");
    const url = String(row.url || "");
    if (!jobId || !/^https:\/\/([a-z]+\.)?linkedin\.com\//.test(url)) continue;
    out.push({
      jobId,
      companyName: String(row.company || ""),
      title: String(row.title || "").slice(0, 300),
      location: String(row.location || ""),
      postedOn: typeof row.posted_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.posted_on) ? row.posted_on : null,
      reposted: isRepostedText(row.posted),
      url: url.split("?")[0],
    });
  }
  return out;
}

export type RepeatTarget = { company: string; domain: string; title: string; query: string };

/** Roles for the weekly repeated-post search: one per company and role, rotating by week. */
export function repeatTargets(rows: Array<{ company: string; domain: string; title: string }>, limit: number, turn: number): RepeatTarget[] {
  const take = Math.floor(limit);
  if (!(take > 0)) return [];
  const seen = new Set<string>();
  const targets: RepeatTarget[] = [];
  for (const row of rows) {
    const key = repostKey(row.title);
    if (!key || !row.company.trim() || !row.domain.trim()) continue;
    const id = `${row.domain}\u0000${key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const company = row.company.replace(/"/g, "");
    const title = row.title.replace(/"/g, "");
    targets.push({ company: row.company, domain: row.domain, title: row.title, query: `"${company}" ${title.slice(0, 80)}` });
  }
  if (targets.length <= take) return targets;
  const start = ((turn * take) % targets.length + targets.length) % targets.length;
  return Array.from({ length: take }, (_, index) => targets[(start + index) % targets.length]);
}

/** Keep only cards whose employer name is the company we searched for. */
export function postingsForCompany(postings: LinkedInPosting[], companyName: string) {
  const target = normalizeCompanyName(companyName);
  if (!target) return [];
  return postings.filter((posting) => normalizeCompanyName(posting.companyName) === target);
}

/**
 * Same display name does not mean same employer ("Moss" the dev tool vs a
 * fleet company called Moss). The LLM checks titles and locations against the
 * company's description; without an LLM only distinctive names (6+ letters)
 * are accepted.
 */
export async function confirmEmployer(
  company: { name: string; domain: string; description?: string },
  postings: LinkedInPosting[],
  llm: LlmDeps
) {
  if (!postings.length) return { accepted: [] as LinkedInPosting[], via: "rules" as const };
  const verdict = await completeJson<{ same: boolean }>({
    task: "linkedin_employer_v1",
    system: "Decide whether these LinkedIn job cards belong to the described company or to a different company with the same name.",
    user: JSON.stringify({
      schema: '{"same":true}',
      company: { name: company.name, website: company.domain, description: (company.description || "").slice(0, 400) },
      jobs: postings.slice(0, 12).map((posting) => `${posting.title} | ${posting.location}`),
    }),
    maxTokens: 20,
    validate: (value) => typeof (value as { same?: unknown })?.same === "boolean" ? value as { same: boolean } : null,
  }, llm);
  if (verdict.value) return { accepted: verdict.value.same ? postings : [], via: "llm" as const };
  return { accepted: normalizeCompanyName(company.name).length >= 6 ? postings : [], via: "rules" as const };
}

const US_CA = /\b(united states|usa|u\.s\.|remote|canada|[A-Z][a-z]+,\s?(A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]|ON|BC|QC|AB|MB|NS)\b|bay area|new york|toronto|vancouver|montreal)/i;

export function isUsCanadaLocation(location: string) {
  return US_CA.test(location);
}

export type HeadcountObservation = {
  employeeCount: number;
  linkedinUrl: string;
  name: string;
  website: string | null;
  /** HQ country (ISO alpha-2) when LinkedIn lists one. */
  country?: string | null;
};

export function parseScrapeCreatorsCompany(payload: unknown): HeadcountObservation | null {
  const data = payload as Record<string, unknown>;
  const count = Number(data?.employeeCount);
  if (!data || data.success === false || !Number.isFinite(count) || count < 0) return null;
  return {
    employeeCount: Math.round(count),
    linkedinUrl: String(data.url || ""),
    name: String(data.name || ""),
    website: typeof data.website === "string" ? data.website : null,
    country: typeof (data.location as { country?: unknown } | undefined)?.country === "string" ? String((data.location as { country: string }).country).toUpperCase().slice(0, 2) : null,
  };
}

/** Headcount provider: ScrapeCreators by default, Blitz when HEADCOUNT_PROVIDER=blitz. */
export type HeadcountProvider = "scrapecreators" | "blitz";

export function headcountProviderFromEnv(env: Record<string, string | undefined>): HeadcountProvider {
  return env.HEADCOUNT_PROVIDER?.trim().toLowerCase() === "blitz" ? "blitz" : "scrapecreators";
}

/** blitzapi.companies.enrich: {found, company:{employees_on_linkedin, hq:{country_code}}}. */
export function parseBlitzCompany(payload: unknown, linkedinUrl: string): HeadcountObservation | null {
  const data = payload as { found?: unknown; company?: Record<string, unknown> };
  const company = data?.company;
  const count = Number(company?.employees_on_linkedin);
  if (!data || data.found !== true || !company || company.employees_on_linkedin === null || company.employees_on_linkedin === undefined || !Number.isFinite(count) || count < 0) return null;
  const hq = company.hq as { country_code?: unknown } | undefined;
  return {
    employeeCount: Math.round(count),
    linkedinUrl,
    name: String(company.name || ""),
    website: typeof company.website === "string" ? company.website : null,
    country: typeof hq?.country_code === "string" ? hq.country_code.toUpperCase().slice(0, 2) : null,
  };
}

/** Social profile links on a company homepage: free source for handles. */
export function socialProfilesFromHtml(html: string) {
  let xHandle: string | null = null;
  let linkedinUrl: string | null = null;
  for (const match of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const href = match[1];
    const x = href.match(/^https?:\/\/(?:www\.)?(?:twitter|x)\.com\/([A-Za-z0-9_]{1,15})\/?(?:[?#].*)?$/i);
    if (x && !xHandle && !/^(intent|share|home|i|search|hashtag)$/i.test(x[1])) xHandle = x[1];
    const li = href.match(/^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/([A-Za-z0-9_%.-]+)\/?/i);
    if (li && !linkedinUrl) linkedinUrl = `https://www.linkedin.com/company/${li[1]}`;
  }
  return { xHandle, linkedinUrl };
}
