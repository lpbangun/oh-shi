/**
 * Finder adapters that run anywhere fetch runs (Worker, Actions, a container).
 * The browser renderer lives in scripts/sources/render-adapter.ts because it
 * needs Playwright.
 */
import { tregCall, TregBudgetExceeded } from "../radar/treg";
import { probeAtsBySlug } from "../ats-slug-probe";
import { probeCanonicalSource } from "../canonical-source-discovery";
import { isValidYcSlug, ycJobsUrl, ycPagesAreRead } from "../yc-jobs";
import { CANARIES } from "./canaries";
import type { AdapterFinding, CompanyIdentity, SourceAdapter, SourceContext } from "./registry";

const UA = "OH-SHI/1.0 source-finder (https://ohshi.work/about)";

const countingFetcher = (fetcher: typeof fetch) => {
  let requests = 0;
  const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
    requests += 1;
    return fetcher(input, init);
  }) as typeof fetch;
  return { fetcher: wrapped, count: () => requests };
};

const httpsUrlsIn = (value: string) =>
  [...value.matchAll(/https:\/\/[^\s"'<>\\)\]]+/gi)].map((match) => match[0].replace(/[.,;:]+$/, ""));

const decodeHtml = (value: string) => value
  .replace(/&#x2F;/gi, "/").replace(/&#x27;/gi, "'").replace(/&quot;/g, "\"")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

const simplify = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Keep the board links that plausibly belong to this company: the board id
 * resembles the company name or domain label. Third-party text (a forum post,
 * a job aggregator row) can link other companies' boards too.
 */
export function boardLinksForCompany(urls: string[], company: CompanyIdentity) {
  const label = simplify(company.domain.split(".")[0]);
  const name = simplify(company.name);
  const keep = (url: string) => {
    const match = url.match(/(?:ashbyhq\.com|lever\.co|greenhouse\.io\/(?:embed\/job_board\?for=)?|workable\.com|gem\.com|rippling\.com(?:\/[a-z]{2}-[A-Z]{2})?|ycombinator\.com\/companies)\/([^/?#]+)/i)
      || url.match(/https:\/\/([a-z0-9-]+)\.(?:breezy\.hr|bamboohr\.com|recruitee\.com|jobs\.personio\.(?:de|com))/i);
    if (!match) return false;
    const board = simplify(decodeURIComponent(match[1]));
    if (board.length < 3) return false;
    return [label, name].some((target) => target.length >= 3 &&
      (board === target || board.startsWith(target) || target.startsWith(board)));
  };
  return urls.filter(keep);
}

/** 1. The company's own site: homepage, careers links, JSON-LD, sitemap. */
export const siteCrawlAdapter: SourceAdapter = {
  id: "site-crawl",
  version: "1.0",
  label: "Company website: careers links, embedded boards, JobPosting JSON-LD, sitemap",
  tier: "free",
  estCostUsd: 0,
  runtime: "any",
  canaries: CANARIES["site-crawl"],
  async find(company, context) {
    const counter = countingFetcher(context.fetcher);
    const probe = await probeCanonicalSource(company.websiteUrl, { fetcher: counter.fetcher });
    const evidence = probe.detection ? [probe.detection.careersUrl] : [];
    for (const link of probe.externalCareerLinks || []) {
      for (const sample of (link as { sampleUrls?: string[] }).sampleUrls || []) evidence.push(sample);
    }
    return {
      evidenceUrls: probe.detection?.provider === "structured" ? [] : evidence,
      structuredUrl: probe.detection?.provider === "structured" ? probe.detection.careersUrl : null,
      note: `status=${probe.detectionStatus} pages=${probe.pages.length}`,
      costUsd: 0,
      requests: counter.count(),
    };
  },
};

/** 2. Guess the board slug on every ATS with a public feed (identity-checked). */
export const atsSlugAdapter: SourceAdapter = {
  id: "ats-slug",
  version: "1.3",
  label: "Slug guess on 10 ATS feeds (Greenhouse, Lever, Ashby, Workable, Recruitee, Personio, Gem, Rippling, Breezy, BambooHR)",
  tier: "free",
  estCostUsd: 0,
  runtime: "any",
  canaries: CANARIES["ats-slug"],
  async find(company, context) {
    const counter = countingFetcher(context.fetcher);
    const match = await probeAtsBySlug(company.domain, company.name, {
      fetcher: counter.fetcher,
      maxRequests: Number(context.env.SOURCE_SLUG_MAX_REQUESTS) || 45,
    });
    return {
      evidenceUrls: match ? [match.careersUrl] : [],
      note: match ? `confirmed by ${match.confirmedBy}` : "no slug matched",
      costUsd: 0,
      requests: counter.count(),
    };
  },
};

/** 3. YC companies post on ycombinator.com/companies/<slug>/jobs (server-rendered JSON). */
export const ycAdapter: SourceAdapter = {
  id: "yc-jobs",
  version: "1.0",
  label: "Y Combinator company jobs page (Work at a Startup)",
  tier: "free",
  estCostUsd: 0,
  runtime: "any",
  appliesTo: (company) => Boolean(company.ycSlug && isValidYcSlug(company.ycSlug)),
  canaries: CANARIES["yc-jobs"],
  async find(company) {
    // Verification fetches the page itself; the finder only names it.
    return { evidenceUrls: [ycJobsUrl(company.ycSlug!.toLowerCase())], costUsd: 0, requests: 0 };
  },
};

/**
 * 4. Hacker News "Who is hiring?" threads. Startups paste their board link
 * there; Algolia's HN search is free and keyless.
 */
export const hnHiringAdapter: SourceAdapter = {
  id: "hn-hiring",
  version: "1.0",
  label: "Hacker News 'Who is hiring?' posts that link a board (Algolia, free)",
  tier: "free",
  estCostUsd: 0,
  runtime: "any",
  canaries: CANARIES["hn-hiring"],
  async find(company, context) {
    const since = Math.floor(Date.now() / 1000) - 400 * 86_400;
    const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(`"${company.domain}"`)}` +
      `&tags=comment&numericFilters=created_at_i>${since}&hitsPerPage=40`;
    const response = await context.fetcher(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`hn algolia HTTP ${response.status}`);
    const payload = await response.json() as {
      hits?: Array<{ comment_text?: string; story_title?: string }>;
    };
    const hits = (payload.hits || []).filter((hit) => /who is hiring|who's hiring/i.test(hit.story_title || ""));
    const links = hits.flatMap((hit) => httpsUrlsIn(decodeHtml(hit.comment_text || "")));
    const boards = boardLinksForCompany(links, company);
    return {
      evidenceUrls: boards,
      note: `${hits.length} hiring-thread posts, ${links.length} links, ${boards.length} board links`,
      costUsd: 0,
      requests: 1,
    };
  },
};

/**
 * 5. (paid) Treg's job index by employer domain. Rows come from aggregators
 * (Hirebase, JobsPipe, TheirStack, ...) that crawl ATSes and careers pages,
 * including JS ones. Their apply URLs usually point at the real board.
 * Listed at $0.000016 per hit; waterfall is off so one call bills one provider.
 */
export const TREG_JOB_INDEX_ENDPOINT = "treg.companies.jobs.search";
export const tregJobIndexAdapter: SourceAdapter = {
  id: "treg-job-index",
  version: "1.0",
  label: "Treg job index by domain (aggregators; apply links lead to the board)",
  tier: "paid",
  estCostUsd: 0.002,
  runtime: "any",
  // Goes through tregCall (spend ledger and caps); refused while the endpoint is not in TREG_STEPS.
  switchEnv: "SOURCE_TREG_JOB_INDEX",
  canaries: CANARIES["treg-job-index"],
  appliesTo: () => true,
  async find(company, context) {
    // Every paid Treg call goes through tregCall, so the step list, the Treg
    // cap and the shared $5 cap apply (25 Dec 2026: this was the last plain
    // fetch to Treg). This routed endpoint is not in TREG_STEPS, so tregCall
    // refuses it until the owner approves a step and a cap for it.
    if (!context.treg) return { evidenceUrls: [], note: "TREG_TOKEN or spend ledger not set", costUsd: 0, requests: 0 };
    let data: unknown;
    let costUsd = 0;
    try {
      ({ data, costUsd } = await tregCall(TREG_JOB_INDEX_ENDPOINT, {
        method: "POST", body: { domain: company.domain, posted_within_days: 60, limit: 25 },
      }, { ...context.treg, fetcher: context.fetcher }));
    } catch (error) {
      if (error instanceof TregBudgetExceeded) {
        context.spend.capUsd = context.spend.usd;
        return { evidenceUrls: [], note: `treg-job-index skipped: ${error.message}`, costUsd: 0, requests: 0 };
      }
      return { evidenceUrls: [], note: `treg-job-index ${(error as Error).message}`, costUsd: 0, requests: 1 };
    }
    const links = httpsUrlsIn(JSON.stringify(data).replace(/\\\//g, "/"));
    const boards = boardLinksForCompany(links, company);
    const ownSite = links.filter((link) => {
      try { return new URL(link).hostname.replace(/^www\./, "").endsWith(company.domain); } catch { return false; }
    });
    return {
      evidenceUrls: [...boards, ...ownSite].slice(0, 30),
      note: `${boards.length} board links, ${ownSite.length} own-site links`,
      costUsd,
      requests: 1,
    };
  },
};

/**
 * 6. (paid, last step) Read the careers page through a hosted browser that
 * renders JavaScript and gets past bot walls: Context.dev, called through
 * Treg as branddev.web.scrape. About $0.0025 a page; Treg also bills a page
 * that answers 404, so a free check picks the URL first (/careers when it
 * answers, else the homepage). Only links to boards that resemble the company
 * count: rendered pages can link other companies' boards. Off unless
 * SOURCE_PAID=1 and SOURCE_PAGE_READER=1; deep-discover caps it per month.
 * Tested on 20 missed YC companies on 2026-12-22 (via Monid): 5 new US boards.
 */
export const PAGE_READER_ENDPOINT = "branddev.web.scrape";
export const PAGE_READER_PRICE_USD = 0.0026;

async function pageReaderUrl(company: CompanyIdentity, fetcher: typeof fetch) {
  if (company.careersUrl) return company.careersUrl;
  const origin = new URL(company.websiteUrl).origin;
  for (const path of ["/careers", "/jobs"]) {
    try {
      const response = await fetcher(`${origin}${path}`, {
        headers: { "User-Agent": UA, Accept: "text/html" },
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
      });
      try { await response.body?.cancel(); } catch { /* released */ }
      if (response.ok) return response.url || `${origin}${path}`;
    } catch { /* try the next one */ }
  }
  return `${origin}/`;
}

export const paidPageReaderAdapter: SourceAdapter = {
  id: "page-reader",
  version: "1.0",
  label: "Hosted browser reads the careers page (Context.dev via Treg, paid, last step)",
  tier: "paid",
  estCostUsd: PAGE_READER_PRICE_USD,
  runtime: "any",
  switchEnv: "SOURCE_PAGE_READER",
  canaries: CANARIES["page-reader"],
  appliesTo: (company) => Boolean(company.websiteUrl),
  async find(company, context) {
    if (!context.treg) return { evidenceUrls: [], note: "TREG_TOKEN or spend ledger not set", costUsd: 0, requests: 0 };
    const url = await pageReaderUrl(company, context.fetcher);
    let data: unknown;
    let costUsd = 0;
    try {
      // tregCall checks the page-reader step cap, the Treg cap and the shared
      // paid cap, and writes the cost to the run's spend ledger.
      ({ data, costUsd } = await tregCall(PAGE_READER_ENDPOINT, {
        method: "POST", body: { url, formats: { markdown: true } },
      }, { ...context.treg, fetcher: context.fetcher }));
    } catch (error) {
      if (error instanceof TregBudgetExceeded) {
        context.spend.capUsd = context.spend.usd; // stop the paid pass
        return { evidenceUrls: [], note: `page-reader skipped: ${error.message}`, costUsd: 0, requests: 1 };
      }
      // A failed page is still billed (Treg bills 404 pages); the ledger has the exact cost.
      return { evidenceUrls: [], note: `page-reader ${url} ${(error as Error).message}`, costUsd: PAGE_READER_PRICE_USD, requests: 2 };
    }
    const markdown = (data as { markdown?: { data?: unknown } } | null)?.markdown?.data;
    const text = typeof markdown === "string" ? markdown : JSON.stringify(data);
    const links = httpsUrlsIn(text.replace(/\\\//g, "/"));
    const ycSlug = company.ycSlug?.toLowerCase();
    const ownYc = ycSlug ? links.filter((link) => link.toLowerCase().includes(`ycombinator.com/companies/${ycSlug}/`)) : [];
    const boards = [...new Set([...boardLinksForCompany(links, company), ...ownYc])];
    const others = links.filter((link) => /ashbyhq|lever\.co|greenhouse\.io|workable|ycombinator\.com\/companies/.test(link)).length - boards.length;
    return {
      evidenceUrls: boards.slice(0, 30),
      note: `read ${url}; ${boards.length} own board links${others > 0 ? `, ${others} other-company board links dropped` : ""}`,
      costUsd,
      requests: 2,
    };
  },
};

/** Registry order: cheapest and most exact first. The renderer is appended in Node. */
export const WEB_ADAPTERS: SourceAdapter[] = [
  siteCrawlAdapter,
  ...(ycPagesAreRead() ? [ycAdapter] : []),
  atsSlugAdapter,
  hnHiringAdapter,
  tregJobIndexAdapter,
  paidPageReaderAdapter,
];

export type { AdapterFinding, SourceContext };
