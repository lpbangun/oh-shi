/**
 * The company website behind a job board, read from the board itself. Greenhouse
 * and Lever do not give one. Two free signs are safe enough to use: the job
 * links go to the company's own site, or the job text links to a site that has
 * the company's name.
 */
import { parse } from "tldts";
import { registrableDomain } from "./domain-registry";

/** Job software, not a company's own site. */
const JOB_HOST = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|careerpuck\.com|golden-careers\.com|voyse\.io|comeet\.com|myworkdayjobs\.com|icims\.com|smartrecruiters\.com|workable\.com|notion\.site|notion\.so|webflow\.io|wixsite\.com|google\.com|linkedin\.com)$/i;
/** Sites that job text often links to, and that a short company name can match by accident. */
const COMMON_SITE = /^(?:linkedin|facebook|twitter|x|instagram|youtube|youtu|glassdoor|google|goo|gmail|outlook|vimeo|tiktok|bit|medium|notion|techcrunch|forbes|fortune|inc|crunchbase|builtin|github|wikipedia|apple|indeed|greatplacetowork|prnewswire|businesswire|slack-edge|sharepoint|imgur|cloudfront|amazonaws|w3)\.[a-z.]+$/i;

/** The registrable domain of a website that a list gives, or empty when it is job software. */
export function companyDomain(website: string) {
  const domain = registrableDomain(website);
  return JOB_HOST.test(domain) ? "" : domain;
}

const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The site that most job links go to, when that is not the job board itself. */
export function websiteFromJobLinks(urls: string[]) {
  const counts = new Map<string, number>();
  for (const url of urls) {
    let host = "";
    try { host = new URL(url).hostname; } catch { continue; }
    counts.set(host, (counts.get(host) || 0) + 1);
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  if (!top || top[1] * 2 <= urls.length || JOB_HOST.test(top[0])) return "";
  return registrableDomain(top[0]);
}

/** True when the site has exactly the board's or the company's name (figma.com for "Figma"). A link in the company's own job text to such a site is proof enough. */
export function isExactWebsite(domain: string, names: string[]) {
  return nameFit(domain, names.map(plain).filter((name) => name.length >= 2)) === 3;
}

/** How well a domain fits the company: 3 = the same name, 2 = one starts with the other, 1 = the name holds it. */
function nameFit(domain: string, keys: string[]) {
  const label = plain(parse(domain).domainWithoutSuffix || "");
  const whole = plain(domain);
  if (label.length < 2) return 0;
  if (keys.some((key) => key === label || key === whole)) return 3;
  if (label.length < 4) return 0;
  if (keys.some((key) => key.startsWith(label) || (key.length >= 4 && label.startsWith(key)))) return 2;
  return label.length >= 5 && keys.some((key) => key.includes(label) || (key.length >= 5 && label.includes(key))) ? 1 : 0;
}

/** The linked site (or e-mail domain) in the job text that has the company's name. */
export function websiteFromJobText(texts: string[], names: string[]) {
  const keys = [...new Set(names.map(plain).filter((name) => name.length >= 2))];
  const counts = new Map<string, number>();
  for (const text of texts) {
    // Greenhouse sends HTML with its signs written as entities.
    const clean = text.slice(0, 50_000).replace(/&(?:amp;)?(?:nbsp|quot|lt|gt|#39|#x2f);/gi, " ").replace(/&amp;/gi, "&").replace(/%40/g, "@");
    const found = new Set([...clean.matchAll(/(?:https?:\/\/|@|www\.|\b)((?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24})\b/gi)]
      // A real ending only: "logo.png" and "reviews.htm" are files.
      .filter((match) => parse(match[1]).isIcann).map((match) => registrableDomain(match[1])));
    for (const domain of found) if (domain && !COMMON_SITE.test(domain) && !JOB_HOST.test(domain)) counts.set(domain, (counts.get(domain) || 0) + 1);
  }
  const best = [...counts].map(([domain, count]) => ({ domain, count, fit: nameFit(domain, keys) }))
    .filter((item) => item.fit > 0)
    .sort((a, b) => b.fit - a.fit || b.count - a.count || a.domain.length - b.domain.length)[0];
  return best?.domain || "";
}
