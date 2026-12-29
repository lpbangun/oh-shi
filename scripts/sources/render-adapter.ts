/**
 * Browser render as a registry adapter (Node only). Loads the homepage and
 * careers page in Chromium and records every board the page requests, links or
 * embeds. Slow (~8 s a page) and the December test rescued ~11% of JS-only
 * pages, so it runs last, after the free JSON routes.
 *
 * Backends:
 *  - local (default): Playwright on the machine running the script. On GitHub
 *    Actions use HEADLESS_CHANNEL=chrome (preinstalled); in a container set
 *    HEADLESS_EXECUTABLE.
 *  - RENDER_BACKEND=cloudflare: Cloudflare Browser Rendering REST /content
 *    (needs CF_ACCOUNT_ID + CF_BROWSER_TOKEN). Free plan: 10 browser-minutes a
 *    day; Workers Paid: 10 hours a month, then $0.09/hour. Returns rendered
 *    HTML only (no network log), so embedded API calls are missed.
 */
import { chromium, type Browser } from "playwright-core";
import { checkCompany, makeRobotsChecker } from "../discovery/headless-detect";
import { browserEnv } from "../../lib/browser-env.mjs";
import { atsEvidenceUrlsFromHtml } from "../../lib/ats-adapters";
import { parseStructuredCareerPage } from "../../lib/structured-career-page";
import { CANARIES } from "../../lib/sources/canaries";
import { boardLinksForCompany } from "../../lib/sources/adapters";
import { detectionsFromEvidence, type CompanyIdentity, type SourceAdapter } from "../../lib/sources/registry";

/**
 * Rendered pages link other companies' boards too (portfolio pages, customer
 * logos, "built with" footers): the Dec 18 run matched getcargo.io to 9fin's
 * board that way. Keep a board only when it resembles the company or is the
 * company's own YC page.
 */
export function ownBoards(evidence: string[], company: CompanyIdentity) {
  const own = new Set(boardLinksForCompany(evidence, company));
  for (const detection of detectionsFromEvidence(evidence)) {
    if (detection.provider === "yc" && company.ycSlug && detection.boardId === company.ycSlug.toLowerCase()) {
      own.add(detection.careersUrl);
    }
  }
  return [...own];
}

export function createRenderAdapter(env: Record<string, string | undefined> = process.env, chromeArgs: string[] = []) {
  let browser: Browser | null = null;
  const robotsAllowed = makeRobotsChecker();
  const launch = async () => {
    browser ??= await chromium.launch(env.HEADLESS_EXECUTABLE
      ? { env: browserEnv(), executablePath: env.HEADLESS_EXECUTABLE, args: ["--no-sandbox", "--disable-dev-shm-usage", ...chromeArgs] }
      : { env: browserEnv(), channel: env.HEADLESS_CHANNEL || "chrome", args: ["--disable-dev-shm-usage", ...chromeArgs] });
    return browser;
  };

  const adapter: SourceAdapter = {
    id: "render",
    version: "1.0",
    label: env.RENDER_BACKEND === "cloudflare"
      ? "Rendered careers page (Cloudflare Browser Rendering)"
      : "Rendered careers page in Chromium (network calls, iframes, links, JSON-LD)",
    tier: "free",
    estCostUsd: 0,
    runtime: "node",
    canaries: CANARIES.render,
    async find(company, context) {
      if (env.RENDER_BACKEND === "cloudflare") {
        const account = env.CF_ACCOUNT_ID;
        const token = env.CF_BROWSER_TOKEN;
        if (!account || !token) return { evidenceUrls: [], note: "CF_ACCOUNT_ID/CF_BROWSER_TOKEN not set", costUsd: 0, requests: 0 };
        const evidence: string[] = [];
        let structuredUrl: string | null = null;
        const targets = [company.careersUrl, company.websiteUrl, new URL("/careers", company.websiteUrl).href]
          .filter((value): value is string => Boolean(value));
        let requests = 0;
        for (const target of [...new Set(targets)].slice(0, 2)) {
          if (!(await robotsAllowed(target))) continue;
          requests += 1;
          const response = await context.fetcher(
            `https://api.cloudflare.com/client/v4/accounts/${account}/browser-rendering/content`,
            {
              method: "POST",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ url: target, gotoOptions: { waitUntil: "networkidle2", timeout: 20_000 } }),
              signal: AbortSignal.timeout(45_000),
            }
          );
          if (!response.ok) continue;
          const payload = await response.json() as { result?: string };
          const html = payload.result || "";
          evidence.push(...atsEvidenceUrlsFromHtml(html, target));
          try {
            if (!structuredUrl && parseStructuredCareerPage(html, target).length) structuredUrl = target;
          } catch { /* not JSON-LD */ }
        }
        return { evidenceUrls: ownBoards(evidence, company), structuredUrl, costUsd: 0, requests };
      }
      const result = await checkCompany(await launch(), {
        domain: company.domain,
        companyName: company.name,
        websiteUrl: company.websiteUrl,
        careersUrl: company.careersUrl || null,
      }, { robotsAllowed });
      const kept = ownBoards(result.evidenceUrls, company);
      return {
        evidenceUrls: kept,
        structuredUrl: result.structuredUrl,
        note: result.error || `pages=${result.pages.length}` +
          (kept.length < result.evidenceUrls.length ? `; dropped ${result.evidenceUrls.length - kept.length} other-company board link(s)` : ""),
        costUsd: 0,
        requests: result.pages.length,
      };
    },
  };
  return {
    adapter,
    close: async () => {
      // Chrome's close can hang after many contexts (the Dec 18 run stalled
      // here with every company done), so never wait on it for long.
      const current = browser;
      browser = null;
      if (current) {
        await Promise.race([
          current.close().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 10_000).unref()),
        ]);
      }
    },
  };
}
