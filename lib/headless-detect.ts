import {
  atsEvidenceUrlsFromHtml,
  detectAtsCandidatesFromLinks,
  type AtsDetection,
} from "./ats-adapters";
import { registrableDomain } from "./domain-registry";
import { parseStructuredCareerPage } from "./structured-career-page";

/**
 * Pure core of the headless fallback: given what a rendered careers page
 * requested, linked, and contained, find the supported public ATS board (if
 * any). No browser, no network; the browser script and the evals share it.
 */

export const HEADLESS_USER_AGENT = "OH-SHI/1.0 headless-career-detector";

export type RenderedPage = {
  /** Every request URL the page issued (scripts, XHR) plus iframe srcs. */
  requests: string[];
  /** Rendered anchor hrefs. */
  hrefs: string[];
  /** Rendered DOM serialised to HTML. */
  html: string;
  pageUrl: string;
};

export type HeadlessDetection = {
  detections: AtsDetection[];
  /** "embed" when requests/iframes alone pinpoint one board; otherwise "any". */
  basis: "embed" | "any" | "none";
  structured: { url: string; jobCount: number } | null;
};

const GENERIC_BOARD_IDS = new Set([
  "api", "embed", "static", "assets", "_next", "widget", "v0", "v1", "v2", "v3",
  "cdn", "public", "favicon.ico", "robots.txt", "sitemap.xml",
]);

/**
 * Map the API/XHR URLs a JS-rendered widget calls onto the public board URL the
 * existing detector understands. Anything unrecognised is returned unchanged.
 */
export function boardUrlsFromRequest(raw: string): string[] {
  let url: URL;
  try { url = new URL(raw); } catch { return []; }
  const segments = url.pathname.split("/").filter(Boolean);
  const host = url.hostname.toLowerCase();
  const out: string[] = [];
  if (host === "api.lever.co" || host === "api.eu.lever.co") {
    // /v0/postings/<company>
    if (segments[0] === "v0" && segments[1] === "postings" && segments[2]) {
      out.push(`https://jobs.lever.co/${segments[2]}`);
    }
  } else if (host === "boards-api.greenhouse.io") {
    // /v1/boards/<token>/jobs
    if (segments[0] === "v1" && segments[1] === "boards" && segments[2]) {
      out.push(`https://boards.greenhouse.io/${segments[2]}`);
    }
  } else if (host === "api.ashbyhq.com") {
    // /posting-api/job-board/<org>
    if (segments[0] === "posting-api" && segments[1] === "job-board" && segments[2]) {
      out.push(`https://jobs.ashbyhq.com/${segments[2]}`);
    }
  } else if (host === "jobs.ashbyhq.com" && segments[0] === "api") {
    const org = url.searchParams.get("organizationHostedJobsPageName");
    if (org) out.push(`https://jobs.ashbyhq.com/${org}`);
  } else if (host === "apply.workable.com" && segments[0] === "api") {
    // /api/v1/widget/accounts/<co>, /api/v3/accounts/<co>/jobs
    const index = segments.indexOf("accounts");
    if (index >= 0 && segments[index + 1]) {
      out.push(`https://apply.workable.com/${segments[index + 1]}/`);
    }
  } else if (host === "api.smartrecruiters.com") {
    // /v1/companies/<co>/postings
    if (segments[0] === "v1" && segments[1] === "companies" && segments[2]) {
      out.push(`https://careers.smartrecruiters.com/${segments[2]}`);
    }
  } else {
    out.push(url.href);
  }
  return out;
}

function detect(urls: string[]): AtsDetection[] {
  return detectAtsCandidatesFromLinks(urls.flatMap(boardUrlsFromRequest))
    .filter((detection) => !GENERIC_BOARD_IDS.has(detection.boardId.toLowerCase()));
}

export function detectFromRenderedPage(page: RenderedPage): HeadlessDetection {
  // The browser script also lists iframe srcs under `requests`.
  const embed = detect(page.requests);
  const all = detect([
    ...page.requests,
    ...page.hrefs,
    ...atsEvidenceUrlsFromHtml(page.html, page.pageUrl),
  ]);
  let structured: HeadlessDetection["structured"] = null;
  try {
    const jobs = parseStructuredCareerPage(page.html, page.pageUrl);
    if (jobs.length) structured = { url: page.pageUrl, jobCount: jobs.length };
  } catch {
    structured = null;
  }
  // Network requests and iframes are stronger evidence than an outbound link:
  // a page that loads exactly one board is that company's board even if the
  // footer also links somewhere else.
  if (embed.length === 1) return { detections: embed, basis: "embed", structured };
  return { detections: all, basis: all.length ? "any" : "none", structured };
}

const CAREER_TEXT =
  /^(?:careers?|jobs?|we(?:'|’)?re hiring|now hiring|hiring|join (?:us|our team|the team)|open (?:roles|positions)|work (?:with|at) us|view (?:all )?(?:jobs|openings|roles))\b/i;
const CAREER_PATH =
  /(?:^|\/)(?:careers?|jobs?|join(?:-us|-our-team)?|work-with-us|hiring|openings|positions)(?:\/|$)/i;

export type AnchorLink = { href: string; text: string };

/** Choose the most likely careers link from a rendered homepage. */
export function pickCareersLink(anchors: AnchorLink[], pageUrl: string): string | null {
  const site = registrableDomain(pageUrl);
  let best: { href: string; score: number } | null = null;
  for (const anchor of anchors) {
    let url: URL;
    try { url = new URL(anchor.href, pageUrl); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    const direct = detectAtsCandidatesFromLinks([url.href]).length > 0;
    const sameSite = registrableDomain(url.href) === site;
    if (!sameSite && !direct) continue;
    const text = anchor.text.replace(/\s+/g, " ").trim();
    let score = 0;
    if (CAREER_TEXT.test(text)) score += 3;
    if (CAREER_PATH.test(url.pathname) || /^(?:careers?|jobs|join)\./i.test(url.hostname)) score += 2;
    if (direct) score += 4;
    if (!score) continue;
    if (url.pathname === new URL(pageUrl).pathname && url.hostname === new URL(pageUrl).hostname) continue;
    if (!best || score > best.score) best = { href: url.href, score };
  }
  return best?.href ?? null;
}
