import {
  canonicalEndpoint,
  isCompleteProviderPayload,
  normalizeProvider,
  paceCanonicalProviderRequest,
} from "./ats-adapters";
import type { AtsProvider } from "./source-registry";
import { boardOwner } from "./board-identity";
import { extraCareersUrl, isExtraAtsProvider } from "./ats-extra";
import { boundedPage, boundedText, discardResponseBody, PublicWebSession } from "./public-web";

export const ATS_SLUG_PROBE_VERSION = "1.3";

const PROBE_USER_AGENT = "OH-SHI/1.0 ats-slug-probe (https://ohshi.work/about)";

/**
 * Providers whose public board endpoint is keyed by a company-chosen slug that
 * is usually the company's own name. Ordered by how commonly startups use them
 * so the first hit is also the most likely to be right.
 */
export const PROBED_PROVIDERS: AtsProvider[] = [
  "greenhouse", "lever", "ashby", "workable", "recruitee", "personio",
  "gem", "rippling", "breezy", "bamboohr",
];

/**
 * Alias slugs (from the company name or a stripped domain like getacme.com ->
 * acme) are only tried on the providers where an identity check exists or
 * where startups cluster, to keep the request count inside a Worker's budget.
 */
const ALIAS_PROVIDERS: AtsProvider[] = ["ashby", "greenhouse", "lever", "gem", "rippling", "workable"];

const DOMAIN_PREFIX = /^(?:get|use|try|join|with|hello|go|meet|hey|be|the|run|on)(?=[a-z0-9]{3,})/;
const DOMAIN_SUFFIX = /(?<=[a-z0-9]{3,})(?:hq|app|labs|inc|ai|team|io|tech|co|corp|global|technologies|software|careers|jobs)$/;

/**
 * Board names employers pick when the domain label is not their slug:
 * getacme.com -> acme, acmehq.com -> acme, "Acme Robotics" -> acmerobotics, acme-robotics.
 */
export function aliasSlugCandidates(domain: string, companyName = "") {
  const label = domain.split(".")[0].toLowerCase().replace(/[^a-z0-9-]+/g, "");
  const flat = label.replaceAll("-", "");
  const aliases = new Set<string>();
  const stripped = flat.replace(DOMAIN_PREFIX, "");
  aliases.add(stripped);
  aliases.add(stripped.replace(DOMAIN_SUFFIX, ""));
  const name = companyName.toLowerCase()
    .replace(/\b(?:inc|llc|ltd|corp|corporation|co|company|technologies|labs|hq)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, " ").trim();
  if (name) {
    aliases.add(name.replaceAll(" ", ""));
    aliases.add(name.replaceAll(" ", "-"));
    aliases.add(name.split(" ")[0]);
  }
  return [...aliases].filter((value) =>
    value.length >= 3 && !AMBIGUOUS_SLUG.test(value) && value !== label && value !== flat);
}

/**
 * Slugs short or generic enough that a match is more likely to be a different
 * company than the one being probed.
 */
const AMBIGUOUS_SLUG = /^(?:app|api|get|the|inc|team|labs|hq|io|ai|co|dev|web|new|now|one|go|up|my)$/;

export function slugCandidates(domain: string, extraSlugs: string[] = []) {
  const label = domain.split(".")[0].toLowerCase();
  const slugs = new Set<string>();
  for (const value of [...extraSlugs, label]) {
    const normalized = String(value || "").trim().toLowerCase()
      .replace(/[^a-z0-9-]+/g, "");
    if (normalized.length < 3 || AMBIGUOUS_SLUG.test(normalized)) continue;
    slugs.add(normalized);
    // Companies routinely register the hyphenless form of a hyphenated name.
    if (normalized.includes("-")) slugs.add(normalized.replaceAll("-", ""));
  }
  return [...slugs];
}

/**
 * Two companies rarely share a long name or own the same .com. Of 1,360 boards read
 * on 30 Dec 2026, almost all wrong ones had a short word and another web ending.
 */
export function distinctiveSlug(slug: string, domain: string) {
  const flat = slug.replace(/[^a-z0-9]+/g, "");
  const site = domain.toLowerCase().replace(/^www\.|-/g, "");
  // "figureai" spells all of figure.ai, so a short slug is enough there too.
  return flat.length >= 9 || site === `${flat}.com` || site.replaceAll(".", "") === flat;
}

/**
 * A slug match is circumstantial evidence, so require the board itself to name
 * the company and require that name to correspond to the slug we probed. This
 * is what keeps a collision (a different company owning the same slug) from
 * being activated as if it were the candidate.
 */
export function boardNameMatches(boardName: string, companyName: string, slug: string) {
  const simplify = (value: string) =>
    value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const board = simplify(boardName);
  const company = simplify(companyName);
  const target = simplify(slug);
  if (!board) return false;
  if (board === target || board.startsWith(target) || target.startsWith(board)) return true;
  if (!company) return false;
  return board === company || board.startsWith(company) || company.startsWith(board);
}

/** Strict: the board name is the company's whole name (legal suffixes aside), not just its first word. */
export function boardNameIsCompany(boardName: string, companyName: string) {
  const simplify = (value: string) => value.toLowerCase()
    .replace(/\b(?:inc|llc|ltd|corp|corporation|co|company|pbc)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, "");
  const board = simplify(boardName);
  const company = simplify(companyName);
  return board.length >= 3 && (board === company || board.startsWith(company));
}

async function fetchJson(url: string, fetcher: typeof fetch) {
  const response = await fetcher(url, {
    headers: { Accept: "application/json", "User-Agent": PROBE_USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("json")) {
    await discardResponseBody(response);
    return null;
  }
  try {
    return JSON.parse(await boundedText(response, 5_000_000));
  } catch {
    return null;
  }
}

async function fetchProbePayload(
  provider: AtsProvider,
  url: string,
  fetcher: typeof fetch
) {
  if (provider !== "personio") return fetchJson(url, fetcher);
  const response = await fetcher(url, {
    headers: { Accept: "application/xml, text/xml", "User-Agent": PROBE_USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const contentType = response.headers.get("content-type") || "";
  if (!/(?:xml|text\/plain)/i.test(contentType)) {
    await discardResponseBody(response);
    return null;
  }
  return boundedPage(response, 2_000_000);
}

function providerBoardIds(provider: AtsProvider, slug: string) {
  return provider === "personio"
    ? [`${slug}.jobs.personio.de`, `${slug}.jobs.personio.com`]
    : [slug];
}

/** Greenhouse publishes the employer's display name on the board resource. */
export async function greenhouseBoardName(slug: string, fetcher: typeof fetch) {
  const payload = await fetchJson(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}`,
    fetcher
  );
  const name = (payload as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : "";
}

/**
 * Ashby's hosted board resolves the slug to the organization, including the
 * website the employer entered. A matching website is the strongest evidence a
 * non-domain slug belongs to this company.
 */
export async function ashbyOrganization(slug: string, fetcher: typeof fetch) {
  try {
    const response = await fetcher(
      "https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiOrganizationFromHostedJobsPageName",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": PROBE_USER_AGENT },
        body: JSON.stringify({
          operationName: "ApiOrganizationFromHostedJobsPageName",
          variables: { organizationHostedJobsPageName: slug },
          query: "query ApiOrganizationFromHostedJobsPageName($organizationHostedJobsPageName: String!) { organization: organizationFromHostedJobsPageName(organizationHostedJobsPageName: $organizationHostedJobsPageName) { name publicWebsite } }",
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (!response.ok) {
      await discardResponseBody(response);
      return null;
    }
    const payload = JSON.parse(await boundedText(response, 200_000)) as {
      data?: { organization?: { name?: unknown; publicWebsite?: unknown } | null };
    };
    const organization = payload.data?.organization;
    if (!organization) return null;
    return {
      name: typeof organization.name === "string" ? organization.name : "",
      website: typeof organization.publicWebsite === "string" ? organization.publicWebsite : "",
    };
  } catch {
    return null;
  }
}

const registrable = (value: string) => {
  try {
    const host = new URL(/^https?:/i.test(value) ? value : `https://${value}`).hostname.toLowerCase();
    return host.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** The employer's own domain written in the postings is evidence of identity. */
export function payloadMentionsDomain(payload: unknown, domain: string) {
  const target = registrable(domain);
  if (target.length < 4) return false;
  const body = typeof payload === "string" ? payload : JSON.stringify(payload ?? "");
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9-])(?:www\\.)?${escaped}(?![a-z0-9-])`, "i").test(body);
}

export function isRobotsRefusal(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /^robots_/.test(message);
}

export type SlugProbeResult = {
  provider: AtsProvider;
  boardId: string;
  careersUrl: string;
  confirmedBy: "board_name" | "board_url" | "board_website" | "postings_domain";
};

export type SlugProbeOptions = {
  fetcher?: typeof fetch;
  extraSlugs?: string[];
  /** Try name- and stripped-domain aliases (identity-checked). Default true. */
  aliases?: boolean;
  /** Restrict providers (registry and health checks use this). */
  providers?: AtsProvider[];
  /** Stop after this many board requests; a Worker has ~50 subrequests. */
  maxRequests?: number;
};

function careersUrlFor(provider: AtsProvider, slug: string, boardId: string) {
  if (provider === "greenhouse") return `https://job-boards.greenhouse.io/${slug}`;
  if (provider === "lever") return `https://jobs.lever.co/${slug}`;
  if (provider === "ashby") return `https://jobs.ashbyhq.com/${slug}`;
  if (provider === "workable") return `https://apply.workable.com/${slug}/`;
  if (provider === "recruitee") return `https://${slug}.recruitee.com/`;
  if (isExtraAtsProvider(provider)) return extraCareersUrl(provider, boardId);
  return `https://${boardId}/`;
}

/**
 * Website crawling misses any employer whose careers page is client-rendered or
 * bot-protected. These board APIs are public JSON published for exactly this
 * purpose, so probing them recovers employers the crawl cannot reach.
 */
export async function probeAtsBySlug(
  domain: string,
  companyName: string,
  options: SlugProbeOptions = {}
): Promise<SlugProbeResult | null> {
  const fetcher = options.fetcher || fetch;
  const session = new PublicWebSession(fetcher, PROBE_USER_AGENT);
  const guardedFetcher = (async (input: string | URL | Request) =>
    session.fetch(String(input), 5, { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" })) as typeof fetch;
  const allowed = new Set(options.providers || PROBED_PROVIDERS);
  const domainLabel = domain.split(".")[0].toLowerCase().replace(/[^a-z0-9]+/g, "");
  const primary = slugCandidates(domain, options.extraSlugs).map((slug) => ({ slug, alias: false }));
  const aliases = options.aliases === false
    ? []
    : aliasSlugCandidates(domain, companyName)
      .filter((slug) => !primary.some((item) => item.slug === slug))
      .map((slug) => ({ slug, alias: true }));
  let budget = options.maxRequests ?? Number.POSITIVE_INFINITY;
  let probeFailure: unknown = null;
  // Keep scanning after a weak match: a common word ("ramp", "stripe") is often
  // a different employer's board on one ATS and the real board on another.
  const matches: Array<SlugProbeResult & { strength: number; jobs: number }> = [];
  const strongHit = () => matches.some((match) => match.strength >= 2 && match.jobs > 0);
  scan: for (const { slug, alias } of [...primary, ...aliases]) {
    for (const provider of PROBED_PROVIDERS) {
      if (!allowed.has(provider)) continue;
      if (alias && !ALIAS_PROVIDERS.includes(provider)) continue;
      for (const boardId of providerBoardIds(provider, slug)) {
        if (budget <= 0 || strongHit()) break scan;
        budget -= 1;
        try {
          const endpoint = canonicalEndpoint(provider, boardId);
          if (!endpoint) continue;
          await paceCanonicalProviderRequest(provider, fetcher);
          const payload = await fetchProbePayload(provider, endpoint, guardedFetcher);
          if (!payload || !isCompleteProviderPayload(provider, payload)) continue;
          const careersUrl = careersUrlFor(provider, slug, boardId);
          let jobs = 0;
          let texts: string[] = [];
          try {
            const roles = normalizeProvider(provider, payload, boardId);
            jobs = roles.length;
            texts = roles.map((role) => role.description);
          } catch { jobs = 0; }
          // The postings name another company's site, or no site at all under a short
          // common name: "distro" on Lever is not distro.app, "surge" on Breezy not surge.app.
          const foreign = () => {
            const { verdict } = boardOwner({ domain, jobTexts: texts });
            return verdict === "other" || verdict === "similar" || (verdict === "unknown" && !distinctiveSlug(slug, domain));
          };
          const add = (confirmedBy: SlugProbeResult["confirmedBy"], strength: number) =>
            matches.push({ provider, boardId, careersUrl, confirmedBy, strength, jobs });
          if (provider === "greenhouse") {
            const boardName = await greenhouseBoardName(slug, guardedFetcher);
            // An alias slug came from the company name, so checking the board
            // name against it proves nothing: "Supreme Fencing" -> slug
            // "supreme" -> a board named "Supreme". Require the full name.
            if (alias ? !boardNameIsCompany(boardName, companyName) : !boardNameMatches(boardName, companyName, slug)) continue;
            if (!payloadMentionsDomain(payload, domain) && foreign()) continue;
            add(payloadMentionsDomain(payload, domain) ? "postings_domain" : "board_name",
              payloadMentionsDomain(payload, domain) ? 3 : 2);
            continue;
          }
          // These APIs do not expose a trustworthy employer identity, so a slug
          // that is not the registrable domain label needs separate evidence.
          if (payloadMentionsDomain(payload, domain)) {
            add("postings_domain", 3);
            continue;
          }
          if (provider === "ashby") {
            budget -= 1;
            const organization = await ashbyOrganization(slug, fetcher);
            if (organization?.website && registrable(organization.website) === registrable(domain)) {
              add("board_website", 3);
              continue;
            }
            // The employer typed another website: this board is not ours.
            if (organization?.website && boardOwner({ domain, website: organization.website, jobTexts: [] }).verdict === "other") continue;
          }
          if (slug.replaceAll("-", "") === domainLabel && !foreign()) add("board_url", 1);
        } catch (error) {
          // A robots refusal on one ATS host says nothing about the employer's
          // own site. Skip that provider instead of failing the whole candidate,
          // which used to park every non-matching company as "robots blocked".
          if (isRobotsRefusal(error)) continue;
          probeFailure ??= error;
        }
      }
    }
  }
  if (matches.length) {
    // Boards with US jobs first, then stronger identity, then bigger boards;
    // ties keep provider order (most common ATS first).
    const best = [...matches].sort((left, right) =>
      Number(right.jobs > 0) - Number(left.jobs > 0) ||
      right.strength - left.strength ||
      right.jobs - left.jobs)[0];
    return { provider: best.provider, boardId: best.boardId, careersUrl: best.careersUrl, confirmedBy: best.confirmedBy };
  }
  if (probeFailure) throw probeFailure;
  return null;
}
