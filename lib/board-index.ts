/**
 * Pure rules for the job-board index source (board names listed by the Common
 * Crawl URL index). OH SHI lists startups, but a list of every Ashby and
 * Greenhouse board also holds large and public companies, government,
 * schools, hospitals, non-profits and staffing agencies. These rules sort a
 * board into one class from what the board and the company site say.
 */

import { startupRole } from "./morning-jobs";
import { makesOwnProductAndGrows, type ProductProof } from "./own-product";
import { ownTextSaysAgency, ownTextSaysSelfFunded, ownTextSaysStartup, type TextProof } from "./startup-proof";

export type BoardClass =
  | "startup"
  | "public_company"
  | "large"
  | "gov_edu_health_nonprofit"
  | "agency"
  | "old"
  | "no_us_jobs"
  | "no_website"
  | "needs_evidence"
  /** The decent-company check refused it (lib/decent-company.ts). */
  | "not_decent";

export type BoardFacts = {
  name: string;
  domain: string | null;
  northAmericaJobs: number;
  /** Year the company started, when a free source (Wikidata) gives one. */
  foundedYear?: number | null;
  /** The domain belongs to a listed (public) company in a free source. */
  listedCompany?: boolean;
  /** The domain is in a startup source we already trust (our registry, a raise). */
  knownStartup?: boolean;
  /** Wikidata names a parent company (a subsidiary is not a startup). */
  hasParent?: boolean;
  /** Employees, when Wikidata gives a number. */
  employees?: number | null;
  /** ATS of the board. Ashby and Gem are mostly used by startups; the others by all. */
  provider?: string;
  /** Which part of the open jobs has a startup role, and an engineering, data or product role (roleMix). */
  roles?: RoleMix;
  /** What the job texts say about the company (textProof). */
  text?: TextProof;
  /** Own tech product and a growing team, from the open jobs (productProof). */
  product?: ProductProof;
};

export type RoleMix = { jobs: number; startup: number; tech: number };

export function roleMix(titles: string[]): RoleMix {
  const roles = titles.map(startupRole);
  const part = (count: number) => (titles.length ? count / titles.length : 0);
  return {
    jobs: titles.length,
    startup: part(roles.filter(Boolean).length),
    tech: part(roles.filter((role) => role === "engineering" || role === "data_ai" || role === "product").length),
  };
}

/**
 * The second proof, for a company that does not write about its investors: a
 * system or a web address that startups use, and a quarter of the jobs in
 * engineering, data or product. By hand on 28 Dec 2026: about 24 of 28 right.
 * For the other companies on Greenhouse, Lever and Rippling this proves too
 * little (Airbnb, BambooHR and defence contractors have such jobs too).
 */
export function looksLikeATechStartup(provider: string | undefined, domain: string, mix: RoleMix | undefined) {
  return Boolean(mix && mix.jobs >= 3 && mix.tech >= 0.25 && (provider === "ashby" || provider === "gem" || STARTUP_TLD.test(domain)));
}

/** Domain endings that startups use much more than older firms. */
const STARTUP_TLD = /\.(?:ai|io|tech|dev|co|app|health|care|bio|so|xyz|security|build|systems|inc|energy|space|run|sh|gg|new|computer|ml)$/i;

/**
 * The third proof is Logani's definition of a startup without investors: it
 * makes its own tech product and its team still grows. Some jobs must be startup
 * roles or tech roles: without that, about 5 of 16 were clinics and restaurants.
 */
export function growsWithOwnProduct(facts: Pick<BoardFacts, "product" | "roles">) {
  return makesOwnProductAndGrows(facts.product) && Boolean(facts.roles && (facts.roles.startup >= 0.25 || facts.roles.tech >= 0.15));
}

/** More employees than this (Wikidata) is a large company. */
export const LARGE_COMPANY_EMPLOYEES = 2000;

/** More open North America roles than this is a large employer, not a startup. */
export const LARGE_COMPANY_JOBS = 250;
/** Companies founded before this year are not startups for OH SHI. */
export const OLDEST_STARTUP_YEAR = 2008;

const GOV_EDU_TLD = /\.(?:gov|edu|mil|org|k12\.[a-z]{2}\.us)$/i;
const GOV_EDU_NAME = /\b(?:county|city of|state of|department|university|college|school|academy|hospital|health system|medical center|clinic|church|ministr(?:y|ies)|foundation|association|society|institute|museum|library|council|authority|district|nonprofit|non-profit)\b/i;
const AGENCY_NAME = /\b(?:staffing|recruit(?:ing|ment|ers)?|talent (?:partners|solutions|group)|search partners|executive search|placement|employment agency|temp(?:orary)? (?:services|staffing)|outsourcing|consulting|consultants|advisors|advisory|companies|management|agency|workforce|investments?|capital|ventures|vc|growth partners|money transfer|bank|banking|credit union|insurance|llp|law (?:firm|group|offices?)|attorneys|accounting|cpas?|marketing agency|acceleration partners|roofing|solar installers?)\b/i;

/**
 * Size limits for "large". Logani (23 Dec 2026): later-stage private startups
 * are fine, so the size rule is a setting: 0 turns a limit off. A parent
 * company still means "large" (owned by a bigger company).
 */
export type SizeLimits = { maxJobs: number; maxEmployees: number };
export const DEFAULT_SIZE_LIMITS: SizeLimits = { maxJobs: LARGE_COMPANY_JOBS, maxEmployees: LARGE_COMPANY_EMPLOYEES };
export function sizeLimitsFromEnv(env: Record<string, string | undefined>): SizeLimits {
  const read = (value: string | undefined, fallback: number) => {
    const number = Number(value);
    return value !== undefined && value !== "" && Number.isFinite(number) && number >= 0 ? number : fallback;
  };
  return { maxJobs: read(env.BOARD_INDEX_LARGE_JOBS, LARGE_COMPANY_JOBS), maxEmployees: read(env.BOARD_INDEX_LARGE_EMPLOYEES, LARGE_COMPANY_EMPLOYEES) };
}

export function classifyBoard(facts: BoardFacts, limits: SizeLimits = DEFAULT_SIZE_LIMITS): BoardClass {
  if (facts.northAmericaJobs <= 0) return "no_us_jobs";
  if (!facts.domain) return "no_website";
  // Stock-listed comes first: Airbnb and PagerDuty are in the Y Combinator directory too.
  if (facts.listedCompany) return "public_company";
  if (facts.knownStartup) return "startup";
  if (GOV_EDU_TLD.test(facts.domain) || GOV_EDU_NAME.test(facts.name)) return "gov_edu_health_nonprofit";
  if (AGENCY_NAME.test(facts.name)) return "agency";
  // Age does not decide for a company that still grows with its own tech product.
  const ownProduct = growsWithOwnProduct(facts);
  if (facts.foundedYear && facts.foundedYear < OLDEST_STARTUP_YEAR && !ownProduct) return "old";
  if (facts.hasParent) return "large";
  if (limits.maxEmployees > 0 && (facts.employees || 0) > limits.maxEmployees) return "large";
  if (limits.maxJobs > 0 && facts.northAmericaJobs > limits.maxJobs) return "large";
  if (ownTextSaysAgency(facts.text)) return "agency";
  // Logani, 28 Dec 2026: quality before quantity. A company without proof waits.
  if (facts.provider && !ownProduct && !ownTextSaysStartup(facts.text) && !ownTextSaysSelfFunded(facts.text, facts.roles?.startup ?? 0) && !looksLikeATechStartup(facts.provider, facts.domain, facts.roles)) return "needs_evidence";
  return "startup";
}

/** Registry evidence for one board; discovery reads the slug from sourceId and live-checks it. */
export function boardIndexEvidence(input: { name: string; domain: string; provider: string; boardId: string; careersUrl: string; observedAt: string }) {
  return {
    companyName: input.name.slice(0, 200),
    websiteUrl: `https://${input.domain}/`,
    sourceId: `board-index:${input.provider}:${input.boardId}`.slice(0, 200),
    sourceKind: "board-index",
    sourceClassification: "public_ats_board",
    evidenceUrl: input.careersUrl,
    permissionStatus: "permitted",
    sourceTermsUrl: input.careersUrl,
    observedAt: input.observedAt,
    activityState: "unknown",
    reviewStatus: "pending",
  };
}

/** What Wikidata (CC0) says about one company, matched by website or by name. */
export type CompanyFacts = { listed: boolean; foundedYear: number | null; hasParent: boolean; employees: number | null };

const LEGAL_SUFFIX = /[\s,]+(?:inc\.?|incorporated|llc|l\.l\.c\.|ltd\.?|limited|corp\.?|corporation|co\.?|plc|gmbh|s\.a\.|n\.v\.|b\.v\.)$/i;

/** "Black Duck Software, Inc. " -> "Black Duck Software" (for an exact label match). */
export function plainCompanyName(name: string) {
  let out = name.replace(/\s+/g, " ").trim();
  for (let step = 0; step < 2; step += 1) out = out.replace(LEGAL_SUFFIX, "").trim();
  return out;
}

/** The company in a board title: "Kaseya Careers" -> "Kaseya", "LILT (Production)" -> "LILT". */
export function boardCompanyName(title: string) {
  const name = title.replace(/\s+/g, " ").replace(/\s*\((?:production|prod|external|careers|us|usa)\)\s*$/i, "").replace(/\s+(?:careers|jobs|internal)\s*$/i, "").trim();
  return name || title.trim();
}

/** Words that a stock-listed name often adds to the name that people use ("Hims & Hers Health, Inc."). */
const LISTED_NAME_EXTRA = /\s(?:holdings?|group|health|technologies|technology|international|global|platforms|us|usa)$/;

function listedNameKeys(name: string) {
  const plain = plainCompanyName(name.replace(/\s*\/.*$/, "")).toLowerCase().replace(/\.com\b/g, "").replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ").trim();
  return [plain, plain.replace(LISTED_NAME_EXTRA, "")].filter((key) => key.includes(" ") || key.length >= 8);
}

/** Names of all companies in the SEC ticker file (company_tickers.json), to compare with isListedName. */
export function listedNameSet(titles: string[]) {
  return new Set(titles.flatMap((title) => [...listedNameKeys(title), `=${shortName(title)}`]));
}

/** "monday.com Ltd." -> "monday", "Marqeta, Inc." -> "marqeta". */
const shortName = (name: string) => plainCompanyName(name.replace(/\s*\/.*$/, "")).toLowerCase().replace(/\.com\b/g, "");

/** One short word ("Circle", "Arena") is not enough, because many companies share it. With the website word.com it is. */
export function isListedName(name: string, listed: Set<string>, domain: string | null = null) {
  if (listedNameKeys(name).some((key) => listed.has(key))) return true;
  const short = shortName(name);
  return /^[a-z0-9]{4,}$/.test(short) && domain === `${short}.com` && listed.has(`=${short}`);
}

/** "www.instacart.careers" and "instacart.com" both give "instacart". */
export function domainLabel(domain: string) {
  const parts = domain.toLowerCase().replace(/^www\./, "").split(".");
  return parts.length >= 2 ? parts[parts.length - 2] : parts[0] || "";
}

export function websiteVariants(domain: string) {
  const out: string[] = [];
  for (const scheme of ["https", "http"]) {
    for (const host of [domain, `www.${domain}`]) out.push(`${scheme}://${host}`, `${scheme}://${host}/`);
  }
  return out;
}

type FactRow = { w?: { value: string }; label?: { value: string }; inception?: { value: string }; listed?: { value: string }; parent?: { value: string }; emp?: { value: string } };

/**
 * Merges Wikidata rows into facts per candidate domain. A website match counts
 * at once. A name match counts only when the item's own website has the same
 * name part as ours (Instacart: instacart.com vs instacart.careers), so that a
 * listed "Render" or "Kong" elsewhere does not mark a startup with that name.
 */
export function mergeCompanyFacts(candidates: Array<{ name: string; domain: string }>, rows: FactRow[], registrable: (host: string) => string) {
  const facts = new Map<string, CompanyFacts>();
  for (const row of rows) {
    let host = "";
    try { host = registrable(new URL(row.w?.value || "").hostname); } catch { continue; }
    if (!host) continue;
    const label = (row.label?.value || "").toLowerCase();
    for (const candidate of candidates) {
      const byWebsite = host === candidate.domain;
      // Short names ("Hex") match too many items: a name match needs 5+ letters.
      const byName = label.length >= 5 && label === plainCompanyName(candidate.name).toLowerCase() && domainLabel(host) === domainLabel(candidate.domain);
      if (!byWebsite && !byName) continue;
      const entry = facts.get(candidate.domain) || { listed: false, foundedYear: null, hasParent: false, employees: null };
      if (row.listed?.value) entry.listed = true;
      facts.set(candidate.domain, entry);
      // A name match proves too little for the rest: "Socket" (1994) is not socket.dev.
      if (!byWebsite) continue;
      if (row.parent?.value) entry.hasParent = true;
      const year = Number((row.inception?.value || "").slice(0, 4));
      if (year > 1000 && (!entry.foundedYear || year < entry.foundedYear)) entry.foundedYear = year;
      const employees = Number(row.emp?.value);
      if (Number.isFinite(employees) && employees > 0) entry.employees = Math.max(entry.employees || 0, employees);
    }
  }
  return facts;
}

/**
 * One SPARQL query per 30 candidates: by website IRI, and by exact English name.
 * Only "parent organization" (P749) counts as a parent. "Owned by" (P127) also names
 * founders and investors, so it put out Tailscale and Perplexity on 29 Dec 2026.
 */
export async function wikidataCompanyFacts(candidates: Array<{ name: string; domain: string }>, fetcher: typeof fetch, registrable: (host: string) => string, userAgent: string) {
  const rows: FactRow[] = [];
  for (let index = 0; index < candidates.length; index += 30) {
    const batch = candidates.slice(index, index + 30);
    const iris = batch.flatMap((item) => websiteVariants(item.domain)).map((url) => `<${url}>`).join(" ");
    const labels = [...new Set(batch.map((item) => plainCompanyName(item.name)).filter((name) => name.length >= 3))]
      .map((name) => `${JSON.stringify(name)}@en`).join(" ");
    const query = `SELECT ?w ?label ?inception ?listed ?parent ?emp WHERE {
  { VALUES ?w { ${iris} } ?item wdt:P856 ?w . }
  UNION
  { VALUES ?label { ${labels} } ?item rdfs:label ?label ; wdt:P856 ?w . }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P414 ?listed }
  OPTIONAL { ?item wdt:P749 ?parent }
  OPTIONAL { ?item wdt:P1128 ?emp }
}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        // POST: the query is too long for a URL (HTTP 414/431 with GET).
        const response = await fetcher("https://query.wikidata.org/sparql", {
          method: "POST",
          headers: { Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": userAgent },
          body: new URLSearchParams({ query }).toString(),
          signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        rows.push(...((await response.json()) as { results: { bindings: FactRow[] } }).results.bindings);
        break;
      } catch (error) {
        if (attempt === 3) console.warn(`Wikidata facts batch ${index / 30 + 1} failed: ${String(error)}`);
        await new Promise((resolve) => setTimeout(resolve, 5_000 * (attempt + 1)));
      }
    }
  }
  return mergeCompanyFacts(candidates, rows, registrable);
}
