/**
 * Whose job board is it? A board name is not proof: "distro" on Lever belongs to
 * another company than distro.app, and "surge" on Breezy to another than surge.app.
 * This file reads what the board itself says about its owner. No AI.
 */
import { registrableDomain } from "./domain-registry";

/** Sites that job texts name for other reasons than "this is our company". */
const NOT_THE_EMPLOYER = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|ashbyprd\.com|breezy\.hr|gem\.com|rippling\.com|workable\.com|recruitee\.com|bamboohr\.com|personio\.(?:de|com)|linkedin\.com|lnkd\.in|google\.com|goo\.gl|forms\.gle|youtube\.com|youtu\.be|twitter\.com|x\.com|facebook\.com|instagram\.com|tiktok\.com|glassdoor\.[a-z.]+|github\.(?:com|io)|notion\.(?:so|site|com)|medium\.com|substack\.com|loom\.com|vimeo\.com|calendly\.com|typeform\.com|amazonaws\.com|cloudfront\.net|website-files\.com|hs-sales-engage\.com|ycombinator\.com|a16z\.com|crunchbase\.com|builtin[a-z]*\.com|levels\.fyi|techcrunch\.com|forbes\.com|fortune\.com|inc\.com|bloomberg\.com|wsj\.com|nytimes\.com|cnbc\.com|reuters\.com|businesswire\.com|prnewswire\.com|businessinsider\.com|theglobeandmail\.com|time\.com|axios\.com|wired\.com|fastcompany\.com|theinformation\.com|wikipedia\.org|arxiv\.org|apple\.com|microsoft\.com|monday\.com|bill\.com|customer\.io|cursor\.com|cursor\.ai|openai\.com|anthropic\.com|trigger\.dev|vercel\.app|e-verify\.gov|gmail\.com)$|\.(?:gov|edu|mil|js|md|net)$|\.gov\.[a-z]+$/i;

/** Company sites that a text names, without the sites above. */
export function sitesInText(text: string) {
  const sites = new Set<string>();
  for (const match of text.matchAll(/(?:https?:\/\/|www\.|@)([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})/gi)) {
    const host = match[1].toLowerCase().replace(/^www\./, "");
    if (NOT_THE_EMPLOYER.test(host)) continue;
    const site = registrableDomain(host);
    if (site && !NOT_THE_EMPLOYER.test(site)) sites.add(site);
  }
  return sites;
}

const AFFIX = /^(?:get|use|try|join|with|hello|go|meet|hey|be|the|run|on)(?=[a-z0-9]{3,})|(?<=[a-z0-9]{3,})(?:hq|app|labs?|inc|ai|team|io|tech|co|corp|global|technologies|software|careers|jobs|health|robotics)$/g;
const word = (domain: string) => domain.split(".")[0].toLowerCase().replace(/[^a-z0-9]+/g, "");
const core = (domain: string) => word(domain).replace(AFFIX, "").replace(AFFIX, "");

export type BoardOwner = { verdict: "own" | "other" | "similar" | "unknown"; site: string | null };

/**
 * own: the board or its jobs name the company's own site.
 * other: the board's website, or a site that 3 of 10 jobs name, has a different name.
 * similar: the same name with another ending (vibe.co and vibe.codes): a moved
 *   website and a second company look the same here, so the company's own site must decide.
 * unknown: the board names no site.
 */
export function boardOwner(input: { domain: string; website?: string | null; jobTexts: string[] }): BoardOwner {
  const own = registrableDomain(input.domain) || input.domain;
  const website = input.website ? registrableDomain(/^https?:/i.test(input.website) ? input.website : `https://${input.website}`) : null;
  const judge = (site: string): BoardOwner => site === own ? { verdict: "own", site } : { verdict: core(site) === core(own) ? "similar" : "other", site };
  if (website && website === own) return judge(own);
  const count = new Map<string, number>();
  for (const text of input.jobTexts) for (const site of sitesInText(text)) count.set(site, (count.get(site) || 0) + 1);
  if (count.has(own) || input.jobTexts.some((text) => text.toLowerCase().includes(own))) return judge(own);
  if (website && !NOT_THE_EMPLOYER.test(website)) return judge(website);
  const [site, times] = [...count].sort((left, right) => right[1] - left[1])[0] || [null, 0];
  return site && times >= Math.max(1, input.jobTexts.length * 0.3) ? judge(site) : { verdict: "unknown", site: null };
}
