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
import { discardResponseBody, PublicWebSession } from "../public-web";
import {
  candidateDomains, distinctiveName, homepageSiteName, homepageTitle, isParkedPage, nameTokens, NOT_COMPANY_HOST, ownsAStory, PROFILE_HOST,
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
  /** YYYY-MM-DD. With the amount, it keeps out the raises of another company with the same name. */
  announcedOn?: string;
  /** The website the raise already has, if any. */
  storedDomain?: string | null;
  /** From the Form D filing, when there is one. */
  contact?: FormDContact | null;
};
export type FormDContact = { city: string; state: string; phone: string; people: string[] };

export type SiteProof =
  | "story_links_site" | "raise_links_site" | "phone_on_site" | "person_on_site" | "round_on_site" | "person_with_site"
  | "place_on_site" | "same_business" | "stored_on_raise" | "unusual_name" | "exact_domain";
const STRONG = new Set<SiteProof>(["story_links_site", "raise_links_site", "phone_on_site", "person_on_site", "round_on_site", "person_with_site"]);

export type SiteCandidate = { domain: string; from: "story" | "raise" | "search" | "guess"; websiteUrl: string; title: string; proofs: SiteProof[]; reject: string | null };
export type SiteOutcome = { domain: string | null; websiteUrl: string | null; proofs: SiteProof[]; reason: "accepted" | "no_candidate" | "no_proof" | "two_companies"; candidates: SiteCandidate[]; searches: number };

const tag = (xml: string, name: string) => (xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"))?.[1] || "").replace(/<[^<>]+>/g, " ").replace(/&amp;/g, "&").trim();

/** Phone, city and people from a Form D primary_doc.xml. */
export function formDContact(xml: string): FormDContact {
  const issuer = xml.match(/<primaryIssuer>([\s\S]*?)<\/primaryIssuer>/i)?.[1] || "";
  const people = [...xml.matchAll(/<relatedPersonName>([\s\S]*?)<\/relatedPersonName>/gi)]
    .map((match) => `${tag(match[1], "firstName")} ${tag(match[1], "lastName")}`.replace(/\s+/g, " ").trim())
    .filter((name) => /^[^\s]{2,} [^\s]{2,}/.test(name));
  return { city: tag(issuer, "city"), state: tag(issuer, "stateOrCountry"), phone: tag(issuer, "issuerPhoneNumber"), people: [...new Set(people)].slice(0, 6) };
}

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

/**
 * "Mural raised $23M" in 2020 is not the Mural that raised $15M this year.
 * News raises only: a Form D amount is often a part of the announced amount.
 */
export function isOtherRaise(hit: SearchHit, raise: RaiseFacts) {
  if (raise.sourceKind === "form_d") return false;
  const amount = fundingMention(hit.title).amountUsd;
  // A round can be reported in Canadian dollars or rounded, so the limits are wide.
  if (amount && raise.amountUsd && (amount / raise.amountUsd > 1.45 || amount / raise.amountUsd < 0.69)) return true;
  // "€12M" can be stored as 12 or as 14 million dollars. When neither is near our amount, it is another round.
  const foreign = amount ? null : hit.title.match(/[€£]\s?(\d+(?:[.,]\d+)?)\s?(?:m|mn|mln|million)\b/i);
  if (foreign && raise.amountUsd) {
    const stated = Number(foreign[1].replace(",", ".")) * 1_000_000;
    const near = (value: number) => value / raise.amountUsd! >= 0.75 && value / raise.amountUsd! <= 1.33;
    if (!near(stated) && !near(stated * (foreign[0].startsWith("£") ? 1.3 : 1.15))) return true;
  }
  const year = Number(hit.url.match(/\/(20\d{2})[/-]?(?:0[1-9]|1[0-2])\b/)?.[1]);
  return Boolean(year && raise.announcedOn && Number(raise.announcedOn.slice(0, 4)) - year > 1);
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

/** Databases that copy filings and match websites by name: a lead, not a news story. */
const DATABASE_PATH = /\/(?:company|companies|startups?|raises?|deals?|filings?|fundings?|funded|profile|data|directory|private-raises|c|org|organization)\//i;
export const isDatabasePage = (url: string) => { try { return DATABASE_PATH.test(new URL(url).pathname) || PROFILE_HOST.test(hostOf(url)); } catch { return true; } };

/** Pure: outside links on a story page that carry the company's name in the link text or in the address. */
export function siteLinksOnStory(html: string, storyUrl: string, companyName: string) {
  const own = registrableDomain(hostOf(storyUrl));
  const { core } = distinctiveName(companyName);
  const out = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*?href\s*=\s*["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const domain = registrableDomain(hostOf(match[1].replace(/&amp;/g, "&")));
    if (!domain || domain === own || isOther(domain)) continue;
    const linkText = htmlToText(match[2]);
    const label = flat(domain.split(".")[0]);
    const nameInLink = linkText.length <= 60 && textNamesCompany(linkText, companyName) && !mentionsFunding(linkText);
    const deep = new URL(match[1].replace(/&amp;/g, "&")).pathname.length > 12;
    if (core.join("").length >= 3 && label.includes(core.join("")) || nameInLink && !deep) out.add(domain);
  }
  return [...out];
}

/** The words that stories about this raise use most: "Marc" + "apartment owners billing". */
export function storyKeywords(stories: SearchHit[], companyName: string, limit = 3) {
  const counts = new Map<string, number>();
  for (const story of stories) for (const word of businessWords(`${story.title} ${story.snippet}`, companyName)) counts.set(word, (counts.get(word) || 0) + 1);
  return [...counts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([word]) => word);
}

/**
 * Two software companies always share six words ("agents", "customers"). For a
 * one-word name the site must also use the words that the stories repeat: a site
 * about AI agents is not the Nanos that makes "animal" and "medicine" products.
 */
export function onMainTopic(stories: SearchHit[], companyName: string, siteWords: Set<string>) {
  const topic = storyKeywords(stories, companyName, 6);
  return topic.filter((word) => siteWords.has(word)).length * 2 >= topic.length;
}

export type SiteFacts = { domain: string; html: string; text: string; from: SiteCandidate["from"] };

/** The whole name ("trunk technologies"), not only its short form ("trunk"), appears in the text. */
export function fullNameInText(text: string, companyName: string) {
  const { base } = distinctiveName(companyName);
  return base.length > 0 && ` ${text.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ")} `.includes(` ${base.join(" ")} `);
}

/** Pure: which facts of the raise agree with this site? */
export function siteProofs(raise: RaiseFacts, site: SiteFacts, stories: SearchHit[], hits: SearchHit[]): SiteProof[] {
  const proofs: SiteProof[] = [];
  const text = site.text.toLowerCase();
  const { base } = distinctiveName(raise.companyName);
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
  // A one-word name needs a closer match: every "Marc" and "Virt" is some company's name.
  const enough = base.length >= 2 ? 4 : 6;
  const siteWords = businessWords(site.text.slice(0, 12_000), raise.companyName);
  if (outside && sharedBusinessWords(businessWords(outside, raise.companyName), siteWords).length >= enough && (base.length >= 2 || onMainTopic(stories, raise.companyName, siteWords))) proofs.push("same_business");
  const whole = fullNameInText(site.text, raise.companyName) || label.includes(base.join(""));
  if (whole && base.length >= 2 && base.join("").length >= 10 && !isShortOrCommonName(raise.companyName)) proofs.push("unusual_name");
  if (label === base.join("")) proofs.push("exact_domain");
  if (raise.sourceKind !== "form_d" && raise.storedDomain && registrableDomain(raise.storedDomain) === site.domain) proofs.push("stored_on_raise");
  return proofs;
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One strong proof, or two weaker ones that are not both only about the name. */
export function proofIsEnough(proofs: SiteProof[]) {
  if (proofs.some((proof) => STRONG.has(proof))) return true;
  const facts = proofs.filter((proof) => proof === "place_on_site" || proof === "same_business" || proof === "stored_on_raise").length;
  const names = proofs.filter((proof) => proof === "unusual_name" || proof === "exact_domain").length;
  return facts >= 2 || (facts === 1 && names >= 1);
}

const weight = (candidate: SiteCandidate) => candidate.proofs.reduce((sum, proof) => sum + (STRONG.has(proof) ? 3 : proof === "stored_on_raise" ? 2 : 1), 0);

/** Pure: the best proven site, or none when two different companies fit equally well. */
export function chooseSite(candidates: SiteCandidate[]): Pick<SiteOutcome, "domain" | "websiteUrl" | "proofs" | "reason"> {
  const none = { domain: null, websiteUrl: null, proofs: [] as SiteProof[] };
  const usable = candidates.filter((item) => !item.reject);
  if (!usable.length) return { ...none, reason: "no_candidate" };
  const proven = usable.filter((item) => proofIsEnough(item.proofs)).sort((a, b) => weight(b) - weight(a));
  if (!proven.length) return { ...none, reason: "no_proof" };
  const strong = (item: SiteCandidate) => item.proofs.some((proof) => STRONG.has(proof));
  // The site that the story links wins over a namesake that only our own earlier search put on the raise.
  const strongest = proven.filter(strong);
  if (proven[1] && weight(proven[1]) === weight(proven[0]) && strongest.length === 1) return { domain: strongest[0].domain, websiteUrl: strongest[0].websiteUrl, proofs: strongest[0].proofs, reason: "accepted" };
  if (proven[1] && weight(proven[1]) === weight(proven[0])) return { ...none, reason: "two_companies" };
  // The story names earthen.energy, which is down: earthen.io with weak proof is a namesake, not a replacement.
  const label = (domain: string) => domain.split(".")[0];
  const best = proven[0];
  if (!best.proofs.some((proof) => STRONG.has(proof) || proof === "stored_on_raise") &&
    candidates.some((item) => item.from === "story" && item.domain !== best.domain && label(item.domain) === label(best.domain) && /^(?:http_|fetch failed)/.test(item.reject || ""))) return { ...none, reason: "no_proof" };
  return { domain: proven[0].domain, websiteUrl: proven[0].websiteUrl, proofs: proven[0].proofs, reason: "accepted" };
}

export type SiteDeps = {
  fetcher: typeof fetch;
  search: (query: string) => Promise<SearchHit[]>;
  /** Browser read, for pages that are empty without JavaScript or refuse plain requests. Optional. */
  render?: (url: string) => Promise<{ status: number; html: string; text: string; finalUrl: string }>;
  userAgent?: string;
  maxCandidates?: number;
};

const MAX_PAGE_BYTES = 1_500_000;
/** The first part of a page is enough here, so a very large page is cut, not refused. */
async function firstPart(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let out = "";
  let bytes = 0;
  while (bytes < MAX_PAGE_BYTES) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    bytes += value.byteLength;
    out += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return out;
}

export function siteQueries(raise: RaiseFacts) {
  const name = shortName(raise.companyName);
  const round = raise.roundType === "series_a" ? "Series A" : "seed";
  const queries = [`"${name}" raises ${round} funding`];
  if (raise.contact?.people.length) queries.push(`"${name}" ${raise.contact.people[0]} ${raise.contact.city}`.trim());
  else queries.push(`${name} startup official website`);
  return queries;
}

const ABOUT = /(?:^|\/)(?:about(?:-us)?|team|company|our-team|leadership|our-story|story|who-we-are|people|our-people|founders|management|meet-the-team|contact|contact-us)\/?$/i;
const PEOPLE_PAGE = /(?:^|\/)(?:team|our-team|leadership|people|our-people|founders|management|meet-the-team)\/?$/i;
const CONTACT_PAGE = /(?:^|\/)(?:contact|contact-us)\/?$/i;

export async function findCompanySite(raise: RaiseFacts, deps: SiteDeps): Promise<SiteOutcome> {
  const hits: SearchHit[] = [];
  let searches = 0;
  const runSearch = async (query: string) => { searches += 1; const found = await deps.search(query); hits.push(...found); return found; };
  for (const query of siteQueries(raise)) await runSearch(query);

  const session = new PublicWebSession(deps.fetcher, deps.userAgent || RESOLVER_USER_AGENT);
  const read = async (url: string) => {
    const response = await session.fetch(url, 3);
    if (!response.ok || !/html/i.test(response.headers.get("content-type") || "html")) { await discardResponseBody(response); return { status: response.status, html: "", finalUrl: response.url || url }; }
    return { status: response.status, html: await firstPart(response), finalUrl: response.url || url };
  };
  const coreName = distinctiveName(raise.companyName).core.join("");
  const linkedByStory = new Set<string>();
  /** The story's link text itself is the company's name. */
  const storyNamedLink = new Set<string>();
  const from = new Map<string, SiteCandidate["from"]>();
  const add = (domain: string, source: SiteCandidate["from"]) => { if (domain && !isOther(domain) && (!from.has(domain) || source === "story")) from.set(domain, source); };
  const addHits = (found: SearchHit[]) => {
    for (const hit of found) {
      if (isRaiseStory(hit, raise.companyName) && !isDatabasePage(hit.url) && !isOtherRaise(hit, raise)) for (const domain of domainsInStory(hit, raise.companyName)) { linkedByStory.add(domain); if (hit.snippet.toLowerCase().includes(`](https://${domain}`) || hit.snippet.toLowerCase().includes(`](https://www.${domain}`)) storyNamedLink.add(domain); add(domain, "story"); }
      const domain = registrableDomain(hostOf(hit.url));
      const label = flat(domain.split(".")[0]);
      // A company's own site is found at its home page; a database page is deep in someone else's site.
      const shallow = (() => { try { return new URL(hit.url).pathname.split("/").filter(Boolean).length <= 1; } catch { return false; } })();
      if (coreName.length >= 3 && (label.includes(coreName) || shallow && textNamesCompany(hit.title.split(/[|–—:-]/)[0], raise.companyName) && !mentionsFunding(hit.title))) add(domain, "search");
    }
  };
  addHits(hits);
  if (raise.storedDomain) add(registrableDomain(raise.storedDomain), "raise");
  for (const domain of candidateDomains(raise.companyName, raise.evidence)) add(domain, "guess");

  const candidates: SiteCandidate[] = [];
  const tried = new Set<string>();
  const seen = new Set<string>();
  const stories = () => hits.filter((hit) => isRaiseStory(hit, raise.companyName) && !isDatabasePage(hit.url) && !isOtherRaise(hit, raise));
  const prove = (domain: string, html: string, text: string, source: SiteCandidate["from"]) => {
    const proofs = siteProofs(raise, { domain, html, text, from: source }, stories(), hits);
    if (linkedByStory.has(domain) && !proofs.includes("story_links_site")) proofs.unshift("story_links_site");
    // "Critical AI Research" is not criticalresearch.com, and "Tactical Edge Systems" is not tactical-edge.com:
    // a site that never shows the whole name needs a fact from the raise itself.
    const { base, core } = distinctiveName(raise.companyName);
    if (base.length !== core.length && !fullNameInText(text, raise.companyName) && !flat(domain.split(".")[0]).includes(base.join("")) &&
      !proofs.some((proof) => ["phone_on_site", "person_on_site", "person_with_site", "round_on_site"].includes(proof)) && !storyNamedLink.has(domain)) return [];
    return proofs;
  };
  const check = async (domain: string, source: SiteCandidate["from"]) => {
    const candidate: SiteCandidate = { domain, from: source, websiteUrl: `https://${domain}/`, title: "", proofs: [], reject: null };
    candidates.push(candidate);
    // theailandscape.com wrote the story about Avra: a publisher is not the company.
    if (raise.sourceKind !== "form_d" && ownsAStory(domain, raise.evidence, raise.companyName)) { candidate.reject = "publisher_of_the_story"; return; }
    const nameInDomain = coreName.length >= 3 && flat(domain.split(".")[0]).includes(coreName);
    try {
      let page = await read(`https://${domain}/`);
      let text = `${homepageTitle(page.html)} ${htmlToText(page.html)}`;
      if (deps.render && (nameInDomain || source === "story") && (text.length < 200 && page.status < 400 || [401, 403, 429].includes(page.status))) {
        const rendered = await deps.render(`https://${domain}/`).catch(() => null);
        if (rendered && rendered.status < 400 && rendered.text.length > text.length) { page = rendered; text = `${homepageTitle(rendered.html)} ${rendered.text}`; }
      }
      if (!page.html) {
        // The site refuses our reader, but a news story links it under the company's name.
        if (linkedByStory.has(domain) && nameInDomain && [401, 403, 429, 503].includes(page.status)) { candidate.proofs = ["story_links_site"]; seen.add(domain); return; }
        candidate.reject = `http_${page.status}`; return;
      }
      const finalDomain = registrableDomain(hostOf(page.finalUrl));
      if (!finalDomain || isOther(finalDomain)) { candidate.reject = `redirects_to_platform ${page.finalUrl.slice(0, 60)}`; return; }
      if (linkedByStory.has(domain)) linkedByStory.add(finalDomain);
      candidate.domain = finalDomain;
      candidate.websiteUrl = `https://${new URL(page.finalUrl).hostname}/`;
      if (seen.has(finalDomain)) { candidate.reject = "same_as_earlier"; return; }
      seen.add(finalDomain);
      candidate.title = homepageTitle(page.html).slice(0, 120);
      if (isParkedPage(page.html) || /\bfor sale\b/i.test(candidate.title)) { candidate.reject = "parked_or_for_sale"; return; }
      const named = textNamesCompany(candidate.title, raise.companyName) || textNamesCompany(homepageSiteName(page.html), raise.companyName) ||
        textNamesCompany(text.slice(0, 3_000), raise.companyName) || linkedByStory.has(finalDomain) && flat(finalDomain).includes(coreName);
      if (!named) { candidate.reject = "site_does_not_name_company"; return; }
      let html = page.html;
      candidate.proofs = prove(finalDomain, html, text, source);
      if (raise.contact && !candidate.proofs.some((proof) => STRONG.has(proof))) {
        // People pages first, then contact pages: they hold a person, the phone and the city.
        const about = [...page.html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)].map((match) => { try { return new URL(match[1], page.finalUrl); } catch { return null; } })
          .filter((url): url is URL => Boolean(url && ABOUT.test(url.pathname) && registrableDomain(url.hostname) === finalDomain))
          .map((url) => ({ url: url.href, rank: PEOPLE_PAGE.test(url.pathname) ? 0 : CONTACT_PAGE.test(url.pathname) ? 1 : 2 }))
          .sort((a, b) => a.rank - b.rank);
        for (const url of [...new Set(about.map((item) => item.url))].slice(0, 4)) {
          try { const extra = await read(url); html += extra.html; text += ` ${htmlToText(extra.html)}`; } catch { /* optional page */ }
          candidate.proofs = prove(finalDomain, html, text, source);
          if (candidate.proofs.some((proof) => STRONG.has(proof))) break;
        }
      }
      // A guessed address with only the name and the business in common can be anyone's ("Loop Data"
      // sells web security at loopdata.com). A filing gives people, a phone and a city: one must agree.
      if (source === "guess" && raise.sourceKind === "form_d" && !candidate.proofs.some((proof) => STRONG.has(proof) || proof === "place_on_site")) {
        candidate.proofs = candidate.proofs.filter((proof) => proof !== "same_business");
      }
    } catch (error) {
      candidate.reject = ((error as Error).message || "fetch_failed").slice(0, 80);
    }
  };
  const checkNew = async (limit: number) => {
    const order = { story: 0, raise: 1, search: 2, guess: 3 };
    const next = [...from].filter(([domain]) => !tried.has(domain)).sort((a, b) => order[a[1]] - order[b[1]]).slice(0, limit);
    for (const [domain, source] of next) { tried.add(domain); await check(domain, source); }
  };
  await checkNew(deps.maxCandidates ?? 9);
  let choice = chooseSite(candidates);
  if (!choice.domain || !choice.proofs.some((proof) => STRONG.has(proof))) {
    // Second look: open the stories themselves and follow their link to the company.
    const pages = [...new Set([...stories().map((hit) => hit.url), ...raise.evidence.filter((url) => !/sec\.gov|news\.google\./.test(url) && !isDatabasePage(url))])].slice(0, 4);
    for (const url of pages) {
      try {
        const page = await read(url);
        if (!textNamesCompany(htmlToText(page.html), raise.companyName)) continue;
        for (const domain of siteLinksOnStory(page.html, page.finalUrl, raise.companyName)) {
          linkedByStory.add(domain); add(domain, "story");
          const known = candidates.find((item) => item.domain === domain && !item.reject);
          if (known && !known.proofs.includes("story_links_site")) known.proofs.unshift("story_links_site");
          // A story link lets us trust a site that did not name the company before.
          else if (!known) tried.delete(domain);
        }
      } catch { /* the next story may answer */ }
    }
    if (!chooseSite(candidates).domain) {
      const words = storyKeywords(stories(), raise.companyName);
      if (words.length >= 2) addHits(await runSearch(`${shortName(raise.companyName)} ${words.join(" ")}`));
    }
    for (const item of candidates) if (item.reject && linkedByStory.has(item.domain)) seen.delete(item.domain);
    await checkNew(6);
    for (const item of candidates) if (!item.reject && item.proofs.length && !item.proofs.some((proof) => STRONG.has(proof)) && linkedByStory.has(item.domain)) item.proofs.unshift("story_links_site");
    choice = chooseSite(candidates);
  }
  return { ...choice, candidates, searches };
}

/**
 * A company can link a role on its investor's board: Bevado links to Pear VC's
 * board, which holds the jobs of 60 companies. A board with another name is the
 * company's own only when at least half of its jobs name the company.
 */
export function linkedBoardIsCompany(input: { companyName: string; siteDomain: string; boardId: string; jobTexts: string[] }) {
  const board = flat(input.boardId);
  const names = [flat(input.siteDomain.split(".")[0]), distinctiveName(input.companyName).core.join("")].filter((name) => name.length >= 3);
  if (names.some((name) => board.includes(name) || (board.length >= 4 && name.includes(board)))) return true;
  return input.jobTexts.length > 0 && input.jobTexts.filter((text) => textNamesCompany(text, input.companyName)).length * 2 >= input.jobTexts.length;
}

/**
 * A board found by guessing its address ("greenhouse:newton" for Newton
 * Research) can belong to another company with that name, also in the same field:
 * greenhouse:manifest is Manifest Cyber, not the Manifest that raised. So the board
 * or its jobs must name the company's website, or the same long name on another
 * ending (intelligems.io for intelligems.ai).
 */
export function guessedBoardIsCompany(input: { siteDomain: string; boardWebsite: string | null; jobTexts: string[] }) {
  const website = input.boardWebsite ? registrableDomain(hostOf(/^https?:/i.test(input.boardWebsite) ? input.boardWebsite : `https://${input.boardWebsite}`)) : "";
  if (website) return website === registrableDomain(input.siteDomain);
  const jobs = input.jobTexts.join(" ").toLowerCase();
  if (jobs.includes(input.siteDomain)) return true;
  const label = input.siteDomain.split(".")[0];
  return label.length >= 10 && new RegExp(`(?:^|[^a-z0-9-])${escape(label)}\\.[a-z]{2,}`).test(jobs);
}
