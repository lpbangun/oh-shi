/**
 * Finds the company's own job board for a hiring statement, free of charge.
 *
 * A board counts only when the person linked it, or the company's own website
 * links it. We never guess a board from the company name: jobs.ashbyhq.com/kernel
 * belongs to a different Kernel, and a wrong board makes a false "Unposted".
 */
import { detectAtsFromLinks, fetchCanonicalBoard, type AtsDetection } from "../ats-adapters";
import { probeCanonicalSource } from "../canonical-source-discovery";
import { registrableDomain } from "../domain-registry";
import { boundedText, PublicWebSession } from "../public-web";
import { candidateDomains, domainsFromEvidence, scoreHomepage, RESOLVER_USER_AGENT } from "../radar/domain-resolve";
import type { LlmDeps } from "../radar/llm";
import { compareWithBoard, mentionedHandles } from "./scan";
import type { HiringStatement } from "./store";

export type Evidence = { bio: string; text: string };

const linksIn = (value: string) => [...value.matchAll(/https?:\/\/[^\s)"'<>]+/g)].map((match) => match[0].replace(/[.,;:!?]+$/, "").replace(/^http:/, "https:"));

/** Where a t.co short link goes. Null when the host refuses or does not redirect. */
export async function resolveShortLink(url: string, fetcher: typeof fetch) {
  try {
    const response = await new PublicWebSession(fetcher, RESOLVER_USER_AGENT).fetch(url, 3);
    await response.body?.cancel();
    return response.url && !response.url.startsWith("https://t.co/") ? response.url : null;
  } catch { return null; }
}

export async function evidenceLinks(evidence: Evidence, fetcher: typeof fetch) {
  const links: string[] = [];
  for (const link of [...linksIn(evidence.text), ...linksIn(evidence.bio)].slice(0, 6)) {
    const target = /^https:\/\/t\.co\//.test(link) ? await resolveShortLink(link, fetcher) : link;
    if (target) links.push(target);
  }
  return links;
}

function handlesOnPage(html: string) {
  return new Set([...html.matchAll(/https?:\/\/(?:www\.)?(?:twitter|x)\.com\/@?([A-Za-z0-9_]{1,15})\b/gi)].map((match) => match[1].toLowerCase()));
}

/**
 * The company's website. A domain from the person's own bio or links must name
 * the company. A guessed domain must also link the @handle the person gave,
 * because many startups share a name.
 */
export async function findCompanyDomain(statement: HiringStatement, evidence: Evidence, links: string[], fetcher: typeof fetch) {
  const given = domainsFromEvidence(links, statement.companyName);
  const handles = mentionedHandles(`${evidence.bio} ${evidence.text}`, statement.personHandle);
  const guesses = handles.length ? [...candidateDomains(statement.companyName), ...handles.slice(0, 3).map((handle) => `${handle.replace(/_/g, "")}.com`)] : [];
  const session = new PublicWebSession(fetcher, RESOLVER_USER_AGENT);
  for (const domain of [...new Set([...given, ...guesses])].slice(0, 10)) {
    try {
      const response = await session.fetch(`https://${domain}/`, 3);
      if (!response.ok) continue;
      const html = await boundedText(response, 1_000_000);
      const named = scoreHomepage({ status: response.status, contentType: response.headers.get("content-type"), html, companyName: statement.companyName }).accepted;
      const linked = handles.some((handle) => handlesOnPage(html).has(handle));
      if (given.includes(domain) ? named || linked : named && linked) return registrableDomain(response.url || `https://${domain}/`) || domain;
    } catch { /* next candidate */ }
  }
  return null;
}

/** Fills the company domain, the board and the board status. Any failure leaves "unknown". */
export async function checkBoard(statement: HiringStatement, evidence: Evidence, deps: { fetcher: typeof fetch; llm: LlmDeps; now: Date }): Promise<HiringStatement> {
  const links = await evidenceLinks(evidence, deps.fetcher);
  const domain = statement.companyDomain || await findCompanyDomain(statement, evidence, links, deps.fetcher);
  const result = { ...statement, companyDomain: domain };
  let board: AtsDetection | null = detectAtsFromLinks(statement.boardUrl ? [statement.boardUrl] : links);
  try {
    if (!board && domain) board = (await probeCanonicalSource(`https://${domain}/`, { fetcher: deps.fetcher })).detection;
    if (!board) return result;
    const jobs = (await fetchCanonicalBoard(board.provider, board.boardId, deps.fetcher)).jobs;
    const compared = await compareWithBoard(statement.roles, jobs.map((job) => job.title), deps.llm);
    // Pages that we parse from HTML can be partial: they can prove "posted", never "unposted".
    const partial = board.provider === "structured" || board.provider === "yc";
    const status = compared.status === "unposted" && partial ? "unknown" : compared.status;
    return {
      ...result, boardStatus: status, unpostedRoles: status === "unposted" ? compared.unposted : [],
      boardUrl: board.careersUrl, boardRoleCount: jobs.length, boardCheckedAt: deps.now.toISOString(),
    };
  } catch { return result; }
}
