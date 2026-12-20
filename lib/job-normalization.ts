export type CanonicalJobInput = {
  title: string;
  department?: string;
  location?: string;
  isRemote?: boolean | null;
  descriptionPlain?: string;
  address?: { postalAddress?: { addressCountry?: string } };
};

export const ROLE_FAMILIES = [
  "People operations",
  "GTM",
  "Operations",
  "Data and research",
  "Engineering",
  "Product",
  "Other",
] as const;

export type RoleFamily = (typeof ROLE_FAMILIES)[number];

export const ROLE_FAMILY_ALIASES: Readonly<Record<string, RoleFamily>> = {
  people: "People operations",
  people_operations: "People operations",
  human_resources: "People operations",
  hr: "People operations",
  recruiter: "People operations",
  recruiting: "People operations",
  talent: "People operations",
  workplace: "People operations",
  gtm: "GTM",
  sales: "GTM",
  marketing: "GTM",
  growth: "GTM",
  revenue: "GTM",
  operations: "Operations",
  ops: "Operations",
  chief_of_staff: "Operations",
  data: "Data and research",
  data_research: "Data and research",
  data_and_research: "Data and research",
  research: "Data and research",
  scientist: "Data and research",
  analytics: "Data and research",
  analyst: "Data and research",
  engineering: "Engineering",
  engineer: "Engineering",
  developer: "Engineering",
  dev: "Engineering",
  software: "Engineering",
  product: "Product",
  designer: "Product",
  design: "Product",
  other: "Other",
};

export function normalizeRoleFamily(value: string): RoleFamily | null {
  const trimmed = value.trim();
  const canonical = ROLE_FAMILIES.find(
    (family) => family.toLowerCase() === trimmed.toLowerCase()
  );
  if (canonical) return canonical;
  const slug = trimmed.toLowerCase().replace(/[\s-]+/g, "_");
  return ROLE_FAMILY_ALIASES[slug] || null;
}

export function isUsEligible(job: CanonicalJobInput) {
  const country = (job.address?.postalAddress?.addressCountry || "").trim();
  const location = (job.location || "").trim();
  const usSignal = US_SIGNAL;
  if (/^(?:united states|us|usa)$/i.test(country) || usSignal.test(location)) return true;
  if (country && !/^(?:worldwide|global|anywhere)$/i.test(country)) return false;
  if (job.isRemote !== true) return false;
  // A bare "Remote" role whose title names another country or region
  // ("Head of Compliance (UAE)", "Sales, EMEA") is not open to US workers.
  if (NON_NORTH_AMERICA_SIGNAL.test(job.title || "")) return false;
  // A bare/global remote designation is US-eligible. A location naming another
  // country is not treated as US evidence merely because the role is remote.
  return !location ||
    /^(?:remote|remote[- /](?:global|worldwide)|global|worldwide|anywhere)$/i.test(location);
}

const CANADA_SIGNAL =
  /\b(?:canada|canadian|toronto|vancouver|montr[eé]al|ottawa|calgary|edmonton|waterloo|kitchener|winnipeg|qu[eé]bec|halifax|mississauga|burnaby|victoria,?\s*bc|ontario|british columbia|alberta)\b/i;
const US_SIGNAL =
  /\b(?:united states|usa|u\.s\.|us only|remote(?:\s*[-/(]\s*|\s+)us|new york|san francisco|washington(?:,? dc)?|boston|seattle|austin|los angeles|chicago|denver|atlanta|miami|portland|philadelphia|palo alto|mountain view|brooklyn)\b/i;

const NON_NORTH_AMERICA_SIGNAL =
  /\b(?:uae|dubai|abu dhabi|emea|apac|latam|europe|european|uk|united kingdom|london|ireland|germany|berlin|france|paris|spain|netherlands|amsterdam|poland|india|bangalore|bengaluru|singapore|japan|tokyo|australia|sydney|brazil|mexico|argentina|colombia|philippines|israel|tel aviv|korea|china|hong kong|taiwan|nigeria|kenya|south africa|saudi|qatar)\b/i;

export function isCanadaEligible(job: CanonicalJobInput) {
  const country = (job.address?.postalAddress?.addressCountry || "").trim();
  if (/^(?:ca|can|canada)$/i.test(country)) return true;
  return CANADA_SIGNAL.test(job.location || "");
}

/**
 * OH SHI covers the US and Canada. A role is kept when it is in the US,
 * remote for US workers, or in (or remote for) Canada.
 */
export function isNorthAmericaEligible(job: CanonicalJobInput) {
  return isUsEligible(job) || isCanadaEligible(job);
}

export type JobMarket =
  | "us" | "remote_us" | "canada" | "remote_canada" | "us_and_canada" | "remote" | "other";

/** Market label derived from stored location text and remote status. */
export function jobMarket(job: { location?: string | null; remoteStatus?: string | null }): JobMarket {
  const location = (job.location || "").trim();
  const remote = /remote/i.test(`${location} ${job.remoteStatus || ""}`);
  const us = US_SIGNAL.test(location) || /\b(?:us|usa)\b/.test(location) ||
    /,\s*(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/.test(location);
  const ca = CANADA_SIGNAL.test(location);
  if (us && ca) return "us_and_canada";
  if (us) return remote ? "remote_us" : "us";
  if (ca) return remote ? "remote_canada" : "canada";
  if (remote && (!location || /^(?:remote|remote[- /](?:global|worldwide)|global|worldwide|anywhere)$/i.test(location))) return "remote";
  return "other";
}

export function classifyRole(title: string, department = "") {
  const text = `${title} ${department}`.toLowerCase();
  if (/people|talent|recruit|human resources|\bhr\b|workplace/.test(text)) {
    return "People operations";
  }
  if (/sales|growth|gtm|marketing|capture|revenue/.test(text)) return "GTM";
  if (/operations|chief of staff|strategy/.test(text)) return "Operations";
  if (/research|scient|eval|data|biostat/.test(text)) return "Data and research";
  if (/engineer|developer|technical|software/.test(text)) return "Engineering";
  if (/product|design/.test(text)) return "Product";
  return "Other";
}

export function summarizeCanonicalJob(job: CanonicalJobInput) {
  const description = normalizeCanonicalJobDescription(job);
  return description ? description.slice(0, 220) : `Canonical posting for ${job.title}.`;
}

export function normalizeCanonicalJobDescription(job: CanonicalJobInput) {
  return (job.descriptionPlain || "").replace(/\s+/g, " ").trim();
}

/**
 * Keep the last stored posting body when a later complete snapshot omits it.
 * Ashby, Greenhouse, and Lever completeness checks do not require description
 * fields, so an empty body must not wipe previously verified text.
 */
export function retainCanonicalPostingBody<T extends {
  description: string | null;
  summary: string;
}>(
  incoming: T,
  existing?: { description?: string | null; summary?: string } | null
): T {
  if ((incoming.description || "").trim()) return incoming;
  const storedDescription = existing?.description ?? "";
  if (!storedDescription.trim()) return incoming;
  return {
    ...incoming,
    description: storedDescription,
    summary: existing?.summary || incoming.summary,
  };
}
