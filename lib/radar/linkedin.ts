/**
 * LinkedIn postings (crawl4ai via Treg, $0.00045 a call with rows) and exact
 * headcount (ScrapeCreators via Treg, $0.00188, returns employeeCount).
 *
 * LinkedIn postings are labelled "via LinkedIn" and never verify an opening.
 * They are only searched for companies with no canonical board found, which
 * keeps the call count low and fills the gap where it matters.
 */
import { normalizeCompanyName } from "./raises";

export type LinkedInPosting = {
  jobId: string;
  companyName: string;
  title: string;
  location: string;
  postedOn: string | null;
  url: string;
};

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
      url: url.split("?")[0],
    });
  }
  return out;
}

/** Keep only cards whose employer name is the company we searched for. */
export function postingsForCompany(postings: LinkedInPosting[], companyName: string) {
  const target = normalizeCompanyName(companyName);
  if (!target) return [];
  return postings.filter((posting) => normalizeCompanyName(posting.companyName) === target);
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
