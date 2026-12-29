/**
 * Free company-domain resolution for raises that arrive without one (almost
 * every SEC Form D filing). No paid lookups: candidates come from the raise's
 * own evidence URLs and from a handful of guesses built from the legal name,
 * and a candidate is accepted only when its own homepage names the company.
 *
 * Scoring (`scoreHomepage`) is pure so it can be tested on fixture HTML;
 * fetching (`resolveRaiseDomain`) is robots-aware, one homepage request per
 * candidate, paced per host by the caller-supplied fetcher.
 */
import { registrableDomain } from "../domain-registry";
import { boundedPage, discardResponseBody, PublicWebSession } from "../public-web";
import { inUsCanada, type RaiseRecord } from "./raises";
import { ashbyOrganization } from "../ats-slug-probe";

export const RESOLVER_USER_AGENT = "OH-SHI/1.0 radar-domain-resolver (+https://ohshi.work/about)";
export const RESOLVE_TIMEOUT_MS = 8_000;
export const MAX_CANDIDATES = 8;

/** Legal suffixes dropped before matching or guessing. */
const LEGAL_SUFFIXES = new Set([
  "inc", "incorporated", "llc", "lc", "corp", "corporation", "co", "company", "ltd", "limited",
  "plc", "pbc", "lp", "llp", "holdings", "holding", "group", "the",
]);
/** Words a brand often drops from its domain or title ("Acme Labs" at acme.com). */
const GENERIC_WORDS = new Set([
  "labs", "lab", "technologies", "technology", "tech", "ai", "hq", "software", "systems",
  "solutions", "platforms", "platform", "inc", "app", "apps", "and",
]);

/** Hosts that are never a startup's own site. */
export const NOT_COMPANY_HOST = /(?:^|\.)(?:sec\.gov|techcrunch\.com|crunchbase\.com|globenewswire\.com|prnewswire\.com|businesswire\.com|betakit\.com|finsmes\.com|alleywatch\.com|axios\.com|bloomberg\.com|reuters\.com|forbes\.com|venturebeat\.com|yahoo\.com|google\.com|linkedin\.com|twitter\.com|x\.com|facebook\.com|instagram\.com|youtube\.com|medium\.com|substack\.com|wikipedia\.org|github\.com|apple\.com|godaddy\.com|wix\.com|squarespace\.com|t\.co|bit\.ly)$/i;

/** Common parking / for-sale / placeholder page strings. */
/** Company databases, news sites and platforms: their pages about a company are not its website. */
export const PROFILE_HOST = /(?:^|\.)(?:dealroom\.co|pitchbook\.com|cbinsights\.com|tracxn\.com|zoominfo\.com|rocketreach\.co|apollo\.io|signalhire\.com|glassdoor\.[a-z.]+|indeed\.com|wellfound\.com|angel\.co|ycombinator\.com|producthunt\.com|reddit\.com|quora\.com|tiktok\.com|threads\.net|bizapedia\.com|opencorporates\.com|bbb\.org|yelp\.com|mapquest\.com|formds\.com|intelligence360\.news|streetinsider\.com|marketscreener\.com|benzinga\.com|citybiz\.co|vcnewsdaily\.com|thesaasnews\.com|fundz\.net|parsers\.vc|startupintros\.com|eu-startups\.com|tech\.eu|geekwire\.com|siliconangle\.com|pymnts\.com|fintech\.global|theorg\.com|leadiq\.com|f6s\.com|datanyze\.com|growjo\.com|getlatka\.com|owler\.com|craft\.co|clutch\.co|g2\.com|capterra\.com|trustpilot\.com|uspto\.gov|justia\.com|google\.[a-z.]+|bing\.com|npmjs\.com|pypi\.org|huggingface\.co|framer\.website|webflow\.io|notion\.site|docs\.google\.com|amazon\.com|ashbyhq\.com|lever\.co|greenhouse\.io|workable\.com)$/i;

const PARKED_PATTERNS: RegExp[] = [
  /\bdomain (?:name )?(?:is|may be) for sale\b/i,
  /\bthis domain (?:name )?(?:is|may be) (?:for sale|available)\b/i,
  /\bbuy (?:this|the) domain\b/i,
  /\bmake an offer\b[\s\S]{0,200}\bdomain\b/i,
  /\bdomain (?:has been|is) (?:registered|parked)\b/i,
  /\bthis domain is parked\b/i,
  /\bparked (?:free|domain|page)\b/i,
  /\bdomain parking\b/i,
  /\bsedoparking\b|\bsedo\.com\b/i,
  /\bparkingcrew\b|\bbodis\b|\babove\.com\b|\bparklogic\b|\bdomainmarket\b/i,
  /\bhugedomains\b|\bafternic\b|\bdan\.com\b|\bundeveloped\.com\b|\bdomainagents\b|\bbuydomains\b/i,
  /\bwww\.namebright\.com\b|\bnamecheap\b[\s\S]{0,120}\b(?:parking|registered)\b/i,
  /\bgodaddy\b[\s\S]{0,200}\b(?:parked|for sale|coming soon|domain)\b/i,
  /\brelated searches\b/i,
  // Sales pages that never say "for sale": bean.com.
  /\b(?:acquir(?:e|ing)|purchas(?:e|ing)|inquir(?:e|y) about|own) (?:the |this )?(?:premium )?(?:domain|[a-z0-9-]+\.com)\b[\s\S]{0,3000}\bescrow\b/i,
  /\bescrow\b[\s\S]{0,1500}\bregistrar (?:account|transfer)\b/i,
  /\bwelcome to nginx\b|\bapache2? (?:ubuntu|debian)? ?default page\b|\bit works!\s*<\/h1>/i,
  /<title>\s*index of \//i,
  /\bthis site can(?:'|’)t be reached\b|\baccount (?:has been )?suspended\b/i,
];

export type HomepageInput = {
  status: number;
  contentType: string | null;
  html: string;
  companyName: string;
};

export type HomepageScore = { accepted: boolean; reason: string };

const decodeEntities = (text: string) => text
  .replace(/&amp;/gi, "&").replace(/&#0?39;|&apos;|&#x27;/gi, "'").replace(/&quot;/gi, '"')
  .replace(/&nbsp;/gi, " ").replace(/&#8211;|&#8212;|&ndash;|&mdash;/gi, "-").replace(/&#\d+;/g, " ");

function tokens(text: string) {
  return decodeEntities(text)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Name tokens without legal suffixes, e.g. "Acme Robotics, Inc." -> ["acme", "robotics"]. */
export function nameTokens(companyName: string) {
  const all = tokens(companyName.replace(/\b(?:d\/b\/a|dba|f\/k\/a|fka)\b[\s\S]*$/i, ""));
  const out = all.filter((token) => !LEGAL_SUFFIXES.has(token));
  // "Acme Inc." -> ["acme"]; "The Company Inc." -> [] (nothing distinctive)
  return out;
}

/**
 * The distinctive part of the name: tokens without legal suffixes and, when
 * something else remains, without generic words ("Acme Labs" -> "acme").
 */
export function distinctiveName(companyName: string) {
  const base = nameTokens(companyName);
  const core = base.filter((token) => !GENERIC_WORDS.has(token));
  return { base, core: core.length ? core : base };
}

function containsRun(haystack: string[], needle: string) {
  if (!needle) return false;
  for (let start = 0; start < haystack.length; start += 1) {
    let joined = "";
    for (let end = start; end < haystack.length && joined.length < needle.length; end += 1) {
      joined += haystack[end];
      if (joined === needle) return true;
    }
  }
  return false;
}

/** True when `text` names the company on token boundaries ("Acme Robotics", "AcmeRobotics", "acme"). */
export function textNamesCompany(text: string, companyName: string) {
  const { base, core } = distinctiveName(companyName);
  const titleTokens = tokens(text);
  const needles = [...new Set([base.join(""), core.join("")])].filter((value) => value.length >= 3);
  return needles.some((needle) => containsRun(titleTokens, needle));
}

export function isParkedPage(html: string) {
  const sample = html.slice(0, 60_000);
  return PARKED_PATTERNS.some((pattern) => pattern.test(sample));
}

export function homepageTitle(html: string) {
  return (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").trim();
}

export function homepageSiteName(html: string) {
  const tag = html.match(/<meta\b[^>]*(?:property|name)\s*=\s*["']og:site_name["'][^>]*>/i)?.[0] || "";
  return (tag.match(/content\s*=\s*["']([^"']*)["']/i)?.[1] || "").trim();
}

/** Pure: is this homepage the company's own site? */
export function scoreHomepage(input: HomepageInput): HomepageScore {
  if (input.status !== 200) return { accepted: false, reason: `http_${input.status}` };
  if (input.contentType && !/html/i.test(input.contentType)) return { accepted: false, reason: "not_html" };
  if (!/<html|<title|<head/i.test(input.html.slice(0, 20_000))) return { accepted: false, reason: "not_html" };
  const { core } = distinctiveName(input.companyName);
  if (core.join("").length < 3) return { accepted: false, reason: "name_not_distinctive" };
  if (isParkedPage(input.html)) return { accepted: false, reason: "parked_or_for_sale" };
  const title = homepageTitle(input.html);
  const siteName = homepageSiteName(input.html);
  if (textNamesCompany(title, input.companyName)) return { accepted: true, reason: "title_names_company" };
  if (textNamesCompany(siteName, input.companyName)) return { accepted: true, reason: "og_site_name_names_company" };
  return { accepted: false, reason: title || siteName ? "title_does_not_name_company" : "no_title" };
}

const slugOf = (parts: string[]) => parts.join("").replace(/[^a-z0-9]/g, "");

/** A company-owned domain taken from evidence URLs, when one names the company. */
export function domainsFromEvidence(urls: string[], companyName: string) {
  const out: string[] = [];
  for (const value of urls) {
    let host = "";
    try { host = new URL(value).hostname.toLowerCase(); } catch { continue; }
    if (!host || NOT_COMPANY_HOST.test(host)) continue;
    const domain = registrableDomain(host);
    if (!domain) continue;
    const label = domain.split(".")[0];
    // The name can use the ending too: ENDGAME at end.game.
    const whole = domain.replace(/[^a-z0-9]/g, "") === companyName.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (whole || textNamesCompany(label, companyName) || label.includes(slugOf(distinctiveName(companyName).core))) {
      if (!out.includes(domain)) out.push(domain);
    }
  }
  return out;
}

/** The domain published one of the raise's stories and does not carry the company's name: a news site. */
export function ownsAStory(domain: string, urls: string[], companyName: string) {
  const own = registrableDomain(domain);
  const published = urls.some((value) => { try { return registrableDomain(new URL(value).hostname) === own && new URL(value).pathname.length > 1; } catch { return false; } });
  return published && !domainsFromEvidence([`https://${own}/`], companyName).length;
}

/** News sites, databases and platforms can never be the website of a raised company. */
export const isNotCompanySite = (domain: string, urls: string[], companyName: string) =>
  NOT_COMPANY_HOST.test(domain) || PROFILE_HOST.test(domain) || ownsAStory(domain, urls, companyName);

/**
 * At most MAX_CANDIDATES guesses: <name>.com/.ai/.io/.co, get<name>.com,
 * <name>hq.com, try<name>.com, then the shorter brand (<core>.com) when the
 * legal name carries a generic word.
 */
export function candidateDomains(companyName: string, evidenceUrls: string[] = []) {
  const { base, core } = distinctiveName(companyName);
  const name = slugOf(base);
  const short = slugOf(core);
  const out = [...domainsFromEvidence(evidenceUrls, companyName)];
  if (name.length >= 3 && name.length <= 40) {
    out.push(`${name}.com`, `${name}.ai`, `${name}.io`, `${name}.co`, `get${name}.com`, `${name}hq.com`, `try${name}.com`);
  }
  if (short.length >= 3 && short !== name) out.push(`${short}.com`);
  return [...new Set(out)].slice(0, MAX_CANDIDATES);
}

export type ResolveOutcome = {
  domain: string | null;
  websiteUrl: string | null;
  method: "evidence" | "guess" | null;
  tried: Array<{ domain: string; reason: string }>;
};

/**
 * Wraps a fetcher with an ~8s timeout per request and at most one request per
 * second to the same host. One instance should serve a whole run.
 */
export function pacedFetcher(fetcher: typeof fetch = fetch, options: { perHostMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<unknown>; clock?: () => number } = {}): typeof fetch {
  const last = new Map<string, number>();
  const perHostMs = options.perHostMs ?? 1_000;
  const timeoutMs = options.timeoutMs ?? RESOLVE_TIMEOUT_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const clock = options.clock ?? (() => Date.now());
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const host = new URL(input instanceof Request ? input.url : String(input)).host;
    const wait = (last.get(host) ?? -Infinity) + perHostMs - clock();
    if (wait > 0) await sleep(wait);
    last.set(host, clock());
    return fetcher(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }) as typeof fetch;
}

/**
 * Try candidates in order and stop at the first homepage that names the
 * company. Each candidate costs one robots.txt read plus one homepage request.
 */
export async function resolveRaiseDomain(
  raise: { companyName: string; evidence?: string[] },
  fetcher: typeof fetch,
  options: { maxCandidates?: number; userAgent?: string; evidenceOnly?: boolean } = {},
): Promise<ResolveOutcome> {
  const evidenceDomains = domainsFromEvidence(raise.evidence || [], raise.companyName);
  const candidates = candidateDomains(raise.companyName, raise.evidence || []).slice(0, options.maxCandidates ?? MAX_CANDIDATES);
  const tried: ResolveOutcome["tried"] = [];
  const session = new PublicWebSession(fetcher, options.userAgent || RESOLVER_USER_AGENT);
  // A one-word name ("Sterling") matches many unrelated sites at <word>.com,
  // so a guessed domain is not proof. Only evidence domains count for it.
  const oneWord = nameTokens(raise.companyName).length === 1;
  for (const candidate of candidates) {
    if ((oneWord || options.evidenceOnly) && !evidenceDomains.includes(candidate)) {
      tried.push({ domain: candidate, reason: oneWord ? "one_word_name_needs_evidence" : "guess_is_off" });
      continue;
    }
    let response: Response | null = null;
    try {
      response = await session.fetch(`https://${candidate}/`, 3);
      const html = response.ok ? await boundedPage(response, 1_000_000) : "";
      if (!response.ok) await discardResponseBody(response);
      const score = scoreHomepage({ status: response.status, contentType: response.headers.get("content-type"), html, companyName: raise.companyName });
      tried.push({ domain: candidate, reason: score.reason });
      if (!score.accepted) continue;
      // A redirect to another site is fine only if that site names the company too (it did: we scored it).
      const finalHost = (() => { try { return new URL(response.url || `https://${candidate}/`).hostname; } catch { return candidate; } })();
      const finalDomain = registrableDomain(finalHost) || candidate;
      if (NOT_COMPANY_HOST.test(finalDomain)) { tried[tried.length - 1].reason = "redirects_to_platform"; continue; }
      return { domain: finalDomain, websiteUrl: `https://${finalHost}/`, method: evidenceDomains.includes(candidate) ? "evidence" : "guess", tried };
    } catch (error) {
      if (response) await discardResponseBody(response);
      tried.push({ domain: candidate, reason: ((error as Error).message || "fetch_failed").slice(0, 80) });
    }
  }
  return { domain: null, websiteUrl: null, method: null, tried };
}

/** Pure: the Ashby board slugs a company name most often uses ("Acme Robotics" -> acmerobotics, acme-robotics, acme). */
export function ashbyNameSlugs(companyName: string) {
  const { base, core } = distinctiveName(companyName);
  const out = [base.join(""), base.join("-"), core.join("")].filter((slug) => slug.length >= 3 && slug.length <= 40);
  return [...new Set(out)].slice(0, 3);
}

/**
 * When no guessed domain works (notion.so, a .xyz, a renamed brand), the
 * company's own Ashby board may name its website. Accepted only when the
 * organization's name names the company; the caller still verifies the
 * homepage. At most three small public requests, no cost.
 */
export async function ashbyWebsiteForName(
  companyName: string,
  fetcher: typeof fetch,
  lookup: typeof ashbyOrganization = ashbyOrganization,
): Promise<string | null> {
  for (const slug of ashbyNameSlugs(companyName)) {
    const organization = await lookup(slug, fetcher);
    if (!organization?.website || !organization.name) continue;
    if (!textNamesCompany(organization.name, companyName)) continue;
    const website = /^https?:/i.test(organization.website) ? organization.website : `https://${organization.website}`;
    try {
      const host = new URL(website).hostname;
      if (!host || NOT_COMPANY_HOST.test(host)) continue;
      return `https://${host}/`;
    } catch {
      continue;
    }
  }
  return null;
}

/** Raises worth a lookup: no domain, US/Canada, confidence >= 70, newest first, one per company. */
export function raisesNeedingDomain<T extends Pick<RaiseRecord, "companyName" | "companyDomain" | "country" | "confidence" | "announcedOn">>(raises: T[], limit = 40, minConfidence = 70) {
  const seen = new Set<string>();
  return raises
    .filter((raise) => !raise.companyDomain && inUsCanada(raise) && Number(raise.confidence) >= minConfidence)
    .sort((a, b) => b.announcedOn.localeCompare(a.announcedOn))
    .filter((raise) => {
      const key = slugOf(distinctiveName(raise.companyName).base);
      if (key.length < 3 || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/** Terms that permit automated use of the evidence source, for the discovery registry. */
export function evidenceTerms(sourceKind: string, evidenceUrl: string): string | null {
  if (sourceKind === "form_d") return "https://www.sec.gov/os/accessing-edgar-data";
  let host = "";
  try { host = new URL(evidenceUrl).hostname.replace(/^www\./, ""); } catch { return null; }
  if (host === "techcrunch.com") return "https://techcrunch.com/terms-of-service/";
  if (host === "news.crunchbase.com") return "https://about.crunchbase.com/terms-of-service/";
  return null;
}

/** FNV-1a id, identical to lib/discovery.ts hashId, so queue ids match whichever path inserts first. */
export function discoveryCandidateId(domain: string) {
  let hash = 2166136261;
  for (const character of domain) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `candidate_${(hash >>> 0).toString(36)}`;
}

/**
 * Raises that already carry a domain, worth (re)sending to discovery: US/Canada,
 * confidence >= 70, announced within `days`, newest first, one per domain.
 * The queue insert is idempotent, so a domain already queued is left as it is.
 */
export function raisesWithDomainToQueue<T extends Pick<RaiseRecord, "companyName" | "companyDomain" | "country" | "confidence" | "announcedOn">>(raises: T[], options: { limit?: number; minConfidence?: number; days?: number; now?: number } = {}) {
  const { limit = 100, minConfidence = 70, days = 90, now = Date.now() } = options;
  const since = new Date(now - days * 86_400_000).toISOString().slice(0, 10);
  const seen = new Set<string>();
  return raises
    .filter((raise) => Boolean(raise.companyDomain) && inUsCanada(raise) && Number(raise.confidence) >= minConfidence && raise.announcedOn >= since)
    .sort((a, b) => b.announcedOn.localeCompare(a.announcedOn))
    .filter((raise) => {
      const key = String(raise.companyDomain).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/** Pure: may this raise's domain go to discovery on homepage evidence alone? */
export function homepageEvidenceAllowed(sourceKind: string, evidenceUrl: string, switchValue: string | undefined) {
  return (switchValue || "").trim().toLowerCase() === "on" && !evidenceTerms(sourceKind, evidenceUrl);
}
