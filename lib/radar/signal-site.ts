/**
 * A second, free look for the website of an early-signal company. A name match
 * is not proof: a site needs its name and one fact from the post, or a same-name
 * company on our own list and a strong fact, and two sites never both win.
 */
import { fetchCanonicalBoard } from "../ats-adapters";
import { probeCanonicalSource } from "../canonical-source-discovery";
import { registrableDomain } from "../domain-registry";
import { nameKey } from "../people/board";
import { boundedPage, discardResponseBody, linksFromHtml, PublicWebSession } from "../public-web";
import { shortName, type SearchHit } from "./company-site";
import { candidateDomains, distinctiveName, homepageTitle, isParkedPage, NOT_COMPANY_HOST, PROFILE_HOST, RESOLVER_USER_AGENT, scoreHomepage, textNamesCompany } from "./domain-resolve";
import { isShortOrCommonName, nameWords } from "./free-check/match";
import { htmlToText } from "./free-check/text";

export type Signal = { companyName: string; personName: string; roles: string[] };
export type OwnCompany = { domain: string; jobTitles?: string[] };
export type SignalDeps = { fetcher: typeof fetch; search?: (query: string) => Promise<SearchHit[]>; ours?: OwnCompany[] };
export type SignalProof = "person_on_site" | "role_on_board" | "person_with_site";
export type CandidateResult = { domain: string; proof: SignalProof | null; reject: string | null };
export type SignalResult = { domain: string | null; proof: SignalProof | null; reason: "accepted" | "no_candidate" | "no_proof" | "two_companies" };

const PEOPLE_PARTS = new Set(["about", "about-us", "team", "our-team", "company", "leadership", "people", "our-people", "founders", "story", "our-story", "who-we-are", "management", "meet-the-team"]);
const PEOPLE_FIRST = new Set(["team", "our-team", "meet-the-team", "people", "our-people", "leadership", "founders", "management"]);
const lastPart = (pathname: string) => pathname.split("/").filter(Boolean).pop()?.toLowerCase() || "";
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const roleKey = (value: string) => nameWords(value).join(" ");
const BEFORE = "(?<![\\p{L}\\p{N}])", AFTER = "(?![\\p{L}\\p{N}])";

function personParts(signal: Signal) {
  const parts = signal.personName.trim().split(/\s+/).map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
  const first = parts[0] || "", last = parts[parts.length - 1] || "";
  const letters = (value: string) => [...value.replace(/[^\p{L}]/gu, "")].length;
  const key = nameKey(signal.personName);
  if (parts.length < 2 || letters(first) < 2 || letters(last) < 2 || key === nameKey(signal.companyName) || key === nameKey(shortName(signal.companyName))) return null;
  return { first, last };
}

function namesPerson(text: string, person: { first: string; last: string }) {
  const middle = `[\\p{L}](?:[\\p{L}'’-]*|\\.)`;
  return new RegExp(`${BEFORE}${escape(person.first)}${AFTER}(?:\\s+|\\s+${middle}\\s+)${BEFORE}${escape(person.last)}${AFTER}`, "iu").test(text);
}

function searchSites(hits: SearchHit[], companyName: string) {
  const core = nameKey(distinctiveName(companyName).core.join(""));
  const out: string[] = [];
  for (const hit of hits) {
    let url: URL;
    try { url = new URL(hit.url); } catch { continue; }
    if (url.protocol !== "https:") continue;
    const domain = registrableDomain(url.hostname);
    if (!domain || NOT_COMPANY_HOST.test(domain) || PROFILE_HOST.test(domain)) continue;
    const home = url.pathname === "/" || url.pathname === "";
    if (home || (core.length >= 3 && nameKey(domain.split(".")[0]).includes(core))) out.push(domain);
  }
  return out;
}
/** Check one candidate domain and return the proof, or why it was not proven. */
export async function checkCandidate(signal: Signal, inputDomain: string, deps: SignalDeps, hits: SearchHit[] = []): Promise<CandidateResult> {
  const blank = (domain: string, reject: string): CandidateResult => ({ domain, proof: null, reject });
  if (NOT_COMPANY_HOST.test(inputDomain) || PROFILE_HOST.test(inputDomain)) return blank(inputDomain, "not_company_host");
  const ownFor = (domain: string) => (deps.ours || []).find((item) => registrableDomain(item.domain) === domain);
  let own = ownFor(inputDomain);
  const session = new PublicWebSession(deps.fetcher, RESOLVER_USER_AGENT);
  let response: Response;
  try {
    response = await session.fetch(`https://${inputDomain}/`, 3);
  } catch (error) {
    return blank(inputDomain, ((error as Error).message || "fetch_failed").slice(0, 80));
  }
  const finalUrl = response.url || `https://${inputDomain}/`;
  const finalHost = (() => { try { return new URL(finalUrl).hostname; } catch { return inputDomain; } })();
  const domain = registrableDomain(finalHost) || inputDomain;
  if (domain !== inputDomain && (NOT_COMPANY_HOST.test(domain) || PROFILE_HOST.test(domain))) return blank(domain, "redirects_to_platform");
  own ||= ownFor(domain);
  const contentType = response.headers.get("content-type");
  let html = "";
  if (response.ok) {
    if (/html/i.test(contentType || "html")) html = await boundedPage(response, 3_000_000);
    else await discardResponseBody(response);
  }
  if (html && (isParkedPage(html) || /\bfor sale\b/i.test(homepageTitle(html)))) return blank(domain, "parked_or_for_sale");
  const blocked = response.status === 403 || response.status === 429;
  if (!response.ok && !blocked) return blank(domain, `http_${response.status}`);
  const named = response.ok && scoreHomepage({ status: response.status, contentType, html, companyName: signal.companyName }).accepted;
  if (response.ok && !named && !own) return blank(domain, "site_does_not_name_company");

  const person = personParts(signal);
  const text = html ? `${homepageTitle(html)} ${htmlToText(html)}` : "";
  if (response.ok && person && namesPerson(text, person)) return { domain, proof: "person_on_site", reject: null };
  if (response.ok && person) {
    const links = [...new Set(linksFromHtml(html, finalUrl).filter((url) => {
      try { const parsed = new URL(url); return registrableDomain(parsed.hostname) === domain && PEOPLE_PARTS.has(lastPart(parsed.pathname)); } catch { return false; }
    }))];
    const pages = [...links.filter((url) => PEOPLE_FIRST.has(lastPart(new URL(url).pathname))), ...links.filter((url) => !PEOPLE_FIRST.has(lastPart(new URL(url).pathname)))].slice(0, 5);
    for (const url of pages) {
      try {
        const extra = await session.fetch(url, 3);
        if (!extra.ok) { await discardResponseBody(extra); continue; }
        const pageHtml = await boundedPage(extra, 3_000_000);
        if (namesPerson(`${homepageTitle(pageHtml)} ${htmlToText(pageHtml)}`, person)) return { domain, proof: "person_on_site", reject: null };
      } catch { /* optional people page */ }
    }
  }

  const roleKeys = new Set(signal.roles
    .filter((role) => role.trim().split(/\s+/).filter(Boolean).length > 1)
    .map(roleKey).filter(Boolean));
  if (roleKeys.size) {
    const matchTitles = (titles: string[]) => titles.some((title) => roleKeys.has(roleKey(title)));
    if (own?.jobTitles && matchTitles(own.jobTitles)) return { domain, proof: "role_on_board", reject: null };
    if (response.ok && (!isShortOrCommonName(signal.companyName) || Boolean(own))) {
      try {
        const detection = (await probeCanonicalSource(`https://${domain}/`, { fetcher: deps.fetcher })).detection;
        if (detection) {
          const { jobs } = await fetchCanonicalBoard(detection.provider, detection.boardId, deps.fetcher);
          if (matchTitles(jobs.map((job) => job.title))) return { domain, proof: "role_on_board", reject: null };
        }
      } catch { /* no readable linked board */ }
    }
  }

  if (person) {
    for (const hit of hits) {
      const body = `${hit.title} ${hit.snippet}`;
      if (!namesPerson(body, person) || !textNamesCompany(body, signal.companyName)) continue;
      let hitDomain = "";
      try { hitDomain = registrableDomain(new URL(hit.url).hostname); } catch { /* bad url */ }
      if (hitDomain === domain || new RegExp(`\\b${escape(domain)}\\b`, "i").test(body)) {
        return { domain, proof: "person_with_site", reject: null };
      }
    }
  }
  return blank(domain, "no_proof");
}

export async function findSignalSite(signal: Signal, deps: SignalDeps): Promise<SignalResult> {
  const hits: SearchHit[] = [];
  const name = shortName(signal.companyName) || signal.companyName;
  if (deps.search) {
    for (const query of [`"${name}" "${signal.personName}"`, `${name} startup official website`]) {
      try { hits.push(...(await deps.search(query))); } catch { /* no search answer */ }
    }
  }
  const candidates: string[] = [];
  const add = (value: string) => {
    const domain = registrableDomain(value || "");
    if (!domain || NOT_COMPANY_HOST.test(domain) || PROFILE_HOST.test(domain) || candidates.includes(domain)) return;
    candidates.push(domain);
  };
  for (const item of deps.ours || []) add(item.domain);
  for (const domain of candidateDomains(signal.companyName)) add(domain);
  for (const domain of searchSites(hits, signal.companyName)) add(domain);
  const list = candidates.slice(0, 12);
  if (!list.length) return { domain: null, proof: null, reason: "no_candidate" };
  const proven = new Map<string, SignalProof>();
  for (const domain of list) {
    let result: CandidateResult;
    try { result = await checkCandidate(signal, domain, deps, hits); }
    catch (error) { result = { domain, proof: null, reject: ((error as Error).message || "fetch_failed").slice(0, 80) }; }
    if (result.proof) proven.set(result.domain || domain, result.proof);
  }
  if (!proven.size) return { domain: null, proof: null, reason: "no_proof" };
  if (proven.size > 1) return { domain: null, proof: null, reason: "two_companies" };
  const [[domain, proof]] = [...proven];
  return { domain, proof, reason: "accepted" };
}
