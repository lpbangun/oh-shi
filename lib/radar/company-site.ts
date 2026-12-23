/**
 * Raise -> the company's own website, with proof.
 *
 * A name match is not proof: "Marc", "Reactor" and "Trunk Technologies" each
 * match several companies. A site is accepted only when its own page names the
 * company AND something that comes from the raise agrees with the site: the
 * funding story links it, the Form D phone number or a person named in the
 * filing is on it, the site itself reports the round, or two weaker facts
 * agree (place, what the company does, an unusual name). Each accepted site
 * keeps its list of proofs, so a wrong match can be traced.
 *
 * Everything here is free and pure except `findCompanySite`, which takes its
 * fetcher and search function from the caller.
 */
import { registrableDomain } from "../domain-registry";
import { boundedText, discardResponseBody, PublicWebSession } from "../public-web";
import {
  candidateDomains, distinctiveName, homepageSiteName, homepageTitle, isParkedPage, nameTokens, NOT_COMPANY_HOST,
  RESOLVER_USER_AGENT, textNamesCompany,
} from "./domain-resolve";
import { fundingMention, isShortOrCommonName, mentionsFunding } from "./free-check/match";
import { htmlToText } from "./free-check/text";

export const COMPANY_SITE_VERSION = "1.0";

export type SearchHit = { title: string; url: string; snippet: string };
export type RaiseFacts = {
  companyName: string;
  evidence: string[];
  sourceKind: string;
  roundType: string;
  amountUsd: number | null;
  /** From the Form D filing, when there is one. */
  contact?: FormDContact | null;
};
export type FormDContact = { city: string; state: string; phone: string; people: string[] };

export type SiteProof =
  | "story_links_site" | "raise_links_site" | "phone_on_site" | "person_on_site" | "round_on_site" | "person_with_site"
  | "place_on_site" | "same_business" | "unusual_name" | "exact_domain";
const STRONG = new Set<SiteProof>(["story_links_site", "raise_links_site", "phone_on_site", "person_on_site", "round_on_site", "person_with_site"]);

export type SiteCandidate = { domain: string; from: "story" | "raise" | "search" | "guess"; websiteUrl: string; title: string; proofs: SiteProof[]; reject: string | null };
export type SiteOutcome = { domain: string | null; websiteUrl: string | null; proofs: SiteProof[]; reason: "accepted" | "no_candidate" | "no_proof" | "two_companies"; candidates: SiteCandidate[]; searches: number };

const tag = (xml: string, name: string) => (xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"))?.[1] || "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").trim();

/** Phone, city and people from a Form D primary_doc.xml. */
export function formDContact(xml: string): FormDContact {
  const issuer = xml.match(/<primaryIssuer>([\s\S]*?)<\/primaryIssuer>/i)?.[1] || "";
  const people = [...xml.matchAll(/<relatedPersonName>([\s\S]*?)<\/relatedPersonName>/gi)]
    .map((match) => `${tag(match[1], "firstName")} ${tag(match[1], "lastName")}`.replace(/\s+/g, " ").trim())
    .filter((name) => /^[^\s]{2,} [^\s]{2,}/.test(name));
  return { city: tag(issuer, "city"), state: tag(issuer, "stateOrCountry"), phone: tag(issuer, "issuerPhoneNumber"), people: [...new Set(people)].slice(0, 6) };
}

/** Sites that write about companies. A result here is a story or a profile, never the company's own site. */
const PROFILE_HOST = /(?:^|\.)(?:dealroom\.co|pitchbook\.com|cbinsights\.com|tracxn\.com|zoominfo\.com|rocketreach\.co|apollo\.io|signalhire\.com|glassdoor\.[a-z.]+|indeed\.com|wellfound\.com|angel\.co|ycombinator\.com|producthunt\.com|reddit\.com|quora\.com|tiktok\.com|threads\.net|bizapedia\.com|opencorporates\.com|bbb\.org|yelp\.com|mapquest\.com|formds\.com|intelligence360\.news|streetinsider\.com|marketscreener\.com|benzinga\.com|citybiz\.co|vcnewsdaily\.com|thesaasnews\.com|fundz\.net|parsers\.vc|startupintros\.com|eu-startups\.com|tech\.eu|geekwire\.com|siliconangle\.com|pymnts\.com|fintech\.global|theorg\.com|leadiq\.com|f6s\.com|datanyze\.com|growjo\.com|getlatka\.com|owler\.com|craft\.co|clutch\.co|g2\.com|capterra\.com|trustpilot\.com|uspto\.gov|justia\.com|google\.[a-z.]+|bing\.com|npmjs\.com|pypi\.org|huggingface\.co|notion\.site|docs\.google\.com|amazon\.com|ashbyhq\.com|lever\.co|greenhouse\.io|workable\.com)$/i;

const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
const isOther = (host: string) => !host || NOT_COMPANY_HOST.test(host) || PROFILE_HOST.test(host);
const digits = (value: string) => value.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
const flat = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "");

/** "Name, Inc." -> "Name": how stories and sites write it. */
export function shortName(companyName: string) {
  return companyName.replace(/[,.]?\s+(?:inc|incorporated|corp|corporation|ltd|limited|llc|pbc|co)\.?$/i, "").replace(/[,\s]+$/, "").trim();
}

/** A result about this company's raise: it names the company and talks about funding. */
export function isRaiseStory(hit: SearchHit, companyName: string) {
  const text = `${hit.title} ${hit.snippet}`;
  return textNamesCompany(text, companyName) && mentionsFunding(text);
}

/** Domains that a story links on the company name, or prints next to it. */
export function domainsInStory(hit: SearchHit, companyName: string) {
  const own = registrableDomain(hostOf(hit.url));
  const out = new Set<string>();
  for (const match of hit.snippet.matchAll(/\[([^\]]{1,80})\]\((https?:\/\/[^)\s]+)\)/g)) {
    if (!textNamesCompany(match[1], companyName)) continue;
    const domain = registrableDomain(hostOf(match[2]));
    if (domain && domain !== own && !isOther(domain)) out.add(domain);
  }
  // Printed addresses ("visit www.acme.ai") count only when the address holds the name.
  const { base, core } = distinctiveName(companyName);
  for (const match of hit.snippet.matchAll(/\b((?:[a-z0-9-]+\.)+[a-z]{2,12})\b/gi)) {
    const domain = registrableDomain(match[1].toLowerCase());
    if (!domain || domain === own || isOther(domain)) continue;
    const label = flat(domain.split(".")[0]);
    if (label.includes(base.join("")) || (core.join("").length >= 4 && label.includes(core.join("")))) out.add(domain);
  }
  return [...out];
}

const STOP = new Set(("about above after again against also among amount announced announces based because been before being between both building business businesses capital chief city closes company companies could develop developing development during each early enable enables equity executive expand expansion financing first follow founded founder founders from fund funding funds global growth have help helps including innovation intends into investment investments investor investors its latest launch leading led likely make market million modern more most name next offers officer over participation partners platform plans pre-seed product products provider provides raised raises raising read round secures seed series services seven software solution solutions startup startups strategic support team technologies technology than that their them these they this through time today total under used uses using venture ventures were what when where which while will with within work world would year years your").split(" "));

/** Words that say what the company does, from text about it. */
export function businessWords(text: string, companyName: string) {
  const own = new Set(nameTokens(companyName));
  const out = new Set<string>();
  for (const word of text.replace(/\(https?:[^)]*\)/g, " ").toLowerCase().split(/[^a-z]+/)) {
    if (word.length < 5 || STOP.has(word) || own.has(word)) continue;
    out.add(word.replace(/(?:ies)$/, "y").replace(/(?:ing|s)$/, ""));
  }
  return out;
}

export function sharedBusinessWords(a: Set<string>, b: Set<string>) {
  return [...a].filter((word) => b.has(word));
}

export type SiteFacts = { domain: string; html: string; text: string; from: SiteCandidate["from"] };

/** Pure: which facts of the raise agree with this site? */
export function siteProofs(raise: RaiseFacts, site: SiteFacts, stories: SearchHit[], hits: SearchHit[]): SiteProof[] {
  const proofs: SiteProof[] = [];
  const text = site.text.toLowerCase();
  const { base, core } = distinctiveName(raise.companyName);
  const label = flat(site.domain.split(".")[0]);
  if (stories.some((story) => domainsInStory(story, raise.companyName).includes(site.domain))) proofs.push("story_links_site");
  const contact = raise.contact;
  if (contact) {
    const phone = digits(contact.phone);
    if (phone.length === 10 && digits(site.html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/[()\s.+-]/g, "").replace(/\D+/g, " ")).includes(phone)) proofs.push("phone_on_site");
    const people = contact.people.map((name) => name.toLowerCase());
    // First and last name together; middle names and initials vary.
    const onPage = (body: string, name: string) => {
      const parts = name.split(" ");
      return new RegExp(`\\b${escape(parts[0])}\\b[\\s\\w.'"-]{0,20}\\b${escape(parts[parts.length - 1])}\\b`, "i").test(body);
    };
    if (people.some((name) => onPage(text, name))) proofs.push("person_on_site");
    if (hits.some((hit) => {
      const body = `${hit.title} ${hit.snippet}`;
      return people.some((name) => onPage(body, name)) && textNamesCompany(body, raise.companyName) &&
        (registrableDomain(hostOf(hit.url)) === site.domain || body.toLowerCase().includes(site.domain));
    })) proofs.push("person_with_site");
    if (contact.city.length > 3 && text.includes(contact.city.toLowerCase())) proofs.push("place_on_site");
  }
  for (const sentence of site.text.split(/(?<=[.!?])\s+|\s[|·•→]\s/)) {
    if (sentence.length > 400 || !mentionsFunding(sentence)) continue;
    const mention = fundingMention(sentence);
    if (mention.amountUsd && raise.amountUsd && Math.abs(mention.amountUsd - raise.amountUsd) / raise.amountUsd <= 0.1) { proofs.push("round_on_site"); break; }
  }
  // Only stories count here. The site's own search results would agree with themselves.
  const outside = stories.filter((story) => registrableDomain(hostOf(story.url)) !== site.domain).map((story) => `${story.title} ${story.snippet}`).join(" ");
  if (outside && sharedBusinessWords(businessWords(outside, raise.companyName), businessWords(site.text.slice(0, 12_000), raise.companyName)).length >= 4) proofs.push("same_business");
  if (base.length >= 2 && base.join("").length >= 10 && !isShortOrCommonName(raise.companyName) && core.length >= 1) proofs.push("unusual_name");
  if (label === base.join("")) proofs.push("exact_domain");
  return proofs;
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One strong proof, or two weaker ones that are not both only about the name. */
export function proofIsEnough(proofs: SiteProof[]) {
  if (proofs.some((proof) => STRONG.has(proof))) return true;
  const facts = proofs.filter((proof) => proof === "place_on_site" || proof === "same_business").length;
  const names = proofs.filter((proof) => proof === "unusual_name" || proof === "exact_domain").length;
  return facts >= 2 || (facts === 1 && names >= 1);
}

const weight = (candidate: SiteCandidate) => candidate.proofs.reduce((sum, proof) => sum + (STRONG.has(proof) ? 3 : 1), 0);

/** Pure: the best proven site, or none when two different companies fit equally well. */
export function chooseSite(candidates: SiteCandidate[]): Pick<SiteOutcome, "domain" | "websiteUrl" | "proofs" | "reason"> {
  const none = { domain: null, websiteUrl: null, proofs: [] as SiteProof[] };
  const usable = candidates.filter((item) => !item.reject);
  if (!usable.length) return { ...none, reason: "no_candidate" };
  const proven = usable.filter((item) => proofIsEnough(item.proofs)).sort((a, b) => weight(b) - weight(a));
  if (!proven.length) return { ...none, reason: "no_proof" };
  if (proven[1] && weight(proven[1]) === weight(proven[0])) return { ...none, reason: "two_companies" };
  return { domain: proven[0].domain, websiteUrl: proven[0].websiteUrl, proofs: proven[0].proofs, reason: "accepted" };
}

export type SiteDeps = {
  fetcher: typeof fetch;
  search: (query: string) => Promise<SearchHit[]>;
  userAgent?: string;
  maxCandidates?: number;
};

export function siteQueries(raise: RaiseFacts) {
  const name = shortName(raise.companyName);
  const round = raise.roundType === "series_a" ? "Series A" : "seed";
  const queries = [`"${name}" raises ${round} funding`];
  if (raise.contact?.people.length) queries.push(`"${name}" ${raise.contact.people[0]} ${raise.contact.city}`.trim());
  else queries.push(`${name} startup official website`);
  return queries;
}

const ABOUT = /(?:^|\/)(?:about(?:-us)?|team|company|our-team|leadership)\/?$/i;

export async function findCompanySite(raise: RaiseFacts, deps: SiteDeps): Promise<SiteOutcome> {
  const hits: SearchHit[] = [];
  let searches = 0;
  for (const query of siteQueries(raise)) {
    searches += 1;
    hits.push(...await deps.search(query));
  }
  const stories = hits.filter((hit) => isRaiseStory(hit, raise.companyName));
  const from = new Map<string, SiteCandidate["from"]>();
  const add = (domain: string, source: SiteCandidate["from"]) => { if (domain && !isOther(domain) && !from.has(domain)) from.set(domain, source); };
  for (const story of stories) for (const domain of domainsInStory(story, raise.companyName)) add(domain, "story");
  for (const hit of hits) {
    const domain = registrableDomain(hostOf(hit.url));
    const label = flat(domain.split(".")[0]);
    const core = distinctiveName(raise.companyName).core.join("");
    if (core.length >= 3 && (label.includes(core) || textNamesCompany(hit.title.split(/[|–—:-]/)[0], raise.companyName) && !mentionsFunding(hit.title))) add(domain, "search");
  }
  for (const domain of candidateDomains(raise.companyName, raise.evidence)) add(domain, "guess");

  const session = new PublicWebSession(deps.fetcher, deps.userAgent || RESOLVER_USER_AGENT);
  const read = async (url: string) => {
    const response = await session.fetch(url, 3);
    if (!response.ok || !/html/i.test(response.headers.get("content-type") || "html")) { await discardResponseBody(response); return { status: response.status, html: "", finalUrl: response.url || url }; }
    return { status: response.status, html: await boundedText(response, 1_500_000), finalUrl: response.url || url };
  };
  const candidates: SiteCandidate[] = [];
  const seen = new Set<string>();
  for (const [domain, source] of [...from].slice(0, deps.maxCandidates ?? 9)) {
    const candidate: SiteCandidate = { domain, from: source, websiteUrl: `https://${domain}/`, title: "", proofs: [], reject: null };
    candidates.push(candidate);
    try {
      const page = await read(`https://${domain}/`);
      if (!page.html) { candidate.reject = `http_${page.status}`; continue; }
      const finalDomain = registrableDomain(hostOf(page.finalUrl));
      if (!finalDomain || isOther(finalDomain)) { candidate.reject = "redirects_to_platform"; continue; }
      candidate.domain = finalDomain;
      candidate.websiteUrl = `https://${new URL(page.finalUrl).hostname}/`;
      if (seen.has(finalDomain)) { candidate.reject = "same_as_earlier"; continue; }
      seen.add(finalDomain);
      candidate.title = homepageTitle(page.html).slice(0, 120);
      if (isParkedPage(page.html)) { candidate.reject = "parked_or_for_sale"; continue; }
      let text = `${candidate.title} ${htmlToText(page.html)}`;
      const named = textNamesCompany(candidate.title, raise.companyName) || textNamesCompany(homepageSiteName(page.html), raise.companyName) ||
        textNamesCompany(text.slice(0, 3_000), raise.companyName) || source === "story" && flat(domain).includes(distinctiveName(raise.companyName).core.join(""));
      if (!named) { candidate.reject = "site_does_not_name_company"; continue; }
      let html = page.html;
      candidate.proofs = siteProofs(raise, { domain: finalDomain, html, text, from: source }, stories, hits);
      if (raise.contact && !candidate.proofs.some((proof) => STRONG.has(proof))) {
        // People and addresses are mostly on the about or team page.
        const about = [...page.html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)].map((match) => { try { return new URL(match[1], page.finalUrl); } catch { return null; } })
          .filter((url): url is URL => Boolean(url && ABOUT.test(url.pathname) && registrableDomain(url.hostname) === finalDomain)).map((url) => url.href);
        for (const url of [...new Set(about)].slice(0, 2)) {
          try { const extra = await read(url); html += extra.html; text += ` ${htmlToText(extra.html)}`; } catch { /* optional page */ }
        }
        candidate.proofs = siteProofs(raise, { domain: finalDomain, html, text, from: source }, stories, hits);
      }
    } catch (error) {
      candidate.reject = ((error as Error).message || "fetch_failed").slice(0, 80);
    }
  }
  return { ...chooseSite(candidates), candidates, searches };
}
