/**
 * Headless fallback for JS-only careers pages. Renders each candidate's
 * homepage and careers page in Chrome, runs the existing ATS detection over
 * what the page requested/linked/rendered, and reports evidence to the Worker,
 * which re-derives and verifies everything before publishing.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN
 * Optional: HEADLESS_LIMIT (150), HEADLESS_CONCURRENCY (4), HEADLESS_DEADLINE_MIN (45),
 *   HEADLESS_CHANNEL (chrome), HEADLESS_EXECUTABLE (path; overrides channel), HEADLESS_DRY_RUN=1
 */
import { appendFileSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import {
  HEADLESS_USER_AGENT, detectFromRenderedPage, pickCareersLink,
  type AnchorLink, type HeadlessDetection,
} from "../../lib/headless-detect";
import { browserEnv } from "../../lib/browser-env.mjs";
import { NOT_READ_CHROME_ARGS } from "../../lib/not-read-hosts";
import { PublicWebSession, robotsAllows } from "../../lib/public-web";

export type QueueItem = { domain: string; companyName: string; websiteUrl: string; careersUrl: string | null };
export type CompanyResult = {
  domain: string; evidenceUrls: string[]; structuredUrl: string | null; pages: string[]; error: string | null;
};
export type Deps = {
  robotsAllowed: (url: string) => Promise<boolean>;
  /** Test seam: lets a smoke run stub external hosts. */
  prepareContext?: (context: import("playwright-core").BrowserContext) => Promise<void>;
  navTimeoutMs?: number;
  idleTimeoutMs?: number;
};

const BLOCKED_TYPES = new Set(["image", "font", "media"]);

export function makeRobotsChecker(fetcher: typeof fetch = fetch): Deps["robotsAllowed"] {
  const session = new PublicWebSession(fetcher, HEADLESS_USER_AGENT);
  return async (url) => {
    const parsed = new URL(url);
    const robots = await session.robotsFor(parsed.origin);
    return robotsAllows(robots, `${parsed.pathname}${parsed.search}`, HEADLESS_USER_AGENT);
  };
}

type Rendered = { requests: string[]; hrefs: string[]; anchors: AnchorLink[]; html: string; finalUrl: string };

async function render(browser: Browser, url: string, deps: Deps): Promise<Rendered> {
  const context = await browser.newContext({ userAgent: HEADLESS_USER_AGENT, serviceWorkers: "block" });
  try {
    await context.route("**/*", (route) =>
      BLOCKED_TYPES.has(route.request().resourceType()) ? route.abort() : route.continue());
    // Registered last so test stubs take precedence over the catch-all.
    await deps.prepareContext?.(context);
    const page = await context.newPage();
    const requests = new Set<string>();
    page.on("request", (request) => requests.add(request.url()));
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: deps.navTimeoutMs ?? 20_000 });
    await page.waitForLoadState("networkidle", { timeout: deps.idleTimeoutMs ?? 15_000 }).catch(() => undefined);
    const anchors = await page.$$eval("a[href]", (nodes) =>
      nodes.map((node) => ({ href: (node as HTMLAnchorElement).href, text: node.textContent || "" })));
    const frames = await page.$$eval("iframe[src]", (nodes) => nodes.map((node) => (node as HTMLIFrameElement).src));
    for (const frame of frames) requests.add(frame);
    return {
      requests: [...requests], hrefs: anchors.map((anchor) => anchor.href), anchors,
      html: await page.content(), finalUrl: page.url(),
    };
  } finally {
    await context.close();
  }
}

const dedupe = (items: string[]) => [...new Set(items)];

export async function checkCompany(browser: Browser, item: QueueItem, deps: Deps): Promise<CompanyResult> {
  const result: CompanyResult = { domain: item.domain, evidenceUrls: [], structuredUrl: null, pages: [], error: null };
  const detections: HeadlessDetection[] = [];
  async function visit(url: string): Promise<Rendered | null> {
    if (!(await deps.robotsAllowed(url))) { result.error ||= "robots_policy_disallows_discovery"; return null; }
    const rendered = await render(browser, url, deps);
    if (rendered.finalUrl !== url && !(await deps.robotsAllowed(rendered.finalUrl))) {
      result.error ||= "robots_policy_disallows_discovery"; return null;
    }
    result.pages.push(rendered.finalUrl);
    detections.push(detectFromRenderedPage({
      requests: rendered.requests, hrefs: rendered.hrefs, html: rendered.html, pageUrl: rendered.finalUrl,
    }));
    return rendered;
  }
  try {
    const found = () => detections.some((entry) => entry.detections.length);
    const home = await visit(item.websiteUrl);
    if (!found()) {
      const careers = item.careersUrl ||
        (home ? pickCareersLink(home.anchors, home.finalUrl) : null) ||
        (home ? new URL("/careers", home.finalUrl).href : null);
      if (careers && !result.pages.includes(careers)) await visit(careers);
    }
  } catch (error) {
    result.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  }
  const boards = dedupe(detections.flatMap((entry) => entry.detections.map((d) => d.careersUrl)));
  result.evidenceUrls = boards;
  result.structuredUrl = boards.length ? null : detections.find((entry) => entry.structured)?.structured?.url ?? null;
  if (boards.length || result.structuredUrl) result.error = null;
  return result;
}

async function main() {
  const baseUrl = (process.env.OH_SHI_BASE_URL || "").replace(/\/$/, "");
  const token = process.env.OH_SHI_INGEST_TOKEN || "";
  if (!baseUrl || !token) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");
  const limit = Math.max(1, Number(process.env.HEADLESS_LIMIT) || 150);
  const concurrency = Math.max(1, Math.min(8, Number(process.env.HEADLESS_CONCURRENCY) || 4));
  const deadline = Date.now() + (Number(process.env.HEADLESS_DEADLINE_MIN) || 45) * 60_000;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const queueResponse = await fetch(`${baseUrl}/api/internal/discovery/headless-queue?limit=${limit}`, {
    headers, signal: AbortSignal.timeout(60_000),
  });
  if (!queueResponse.ok) throw new Error(`headless-queue -> HTTP ${queueResponse.status}: ${(await queueResponse.text()).slice(0, 300)}`);
  const { rows } = await queueResponse.json() as { rows: QueueItem[] };
  console.log(`queue=${rows.length}`);

  const browser = await chromium.launch(process.env.HEADLESS_EXECUTABLE
    ? { env: browserEnv(), executablePath: process.env.HEADLESS_EXECUTABLE, args: ["--no-sandbox", ...NOT_READ_CHROME_ARGS] }
    : { env: browserEnv(), channel: process.env.HEADLESS_CHANNEL || "chrome", args: ["--disable-dev-shm-usage", ...NOT_READ_CHROME_ARGS] });
  const deps: Deps = { robotsAllowed: makeRobotsChecker() };
  const results: CompanyResult[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < rows.length && Date.now() < deadline) {
      const item = rows[next++];
      const result = await checkCompany(browser, item, deps);
      results.push(result);
      console.log(`${item.domain}: ${result.evidenceUrls.join(",") || result.structuredUrl || result.error || "nothing"}`);
    }
  }));
  await browser.close();

  const outcomes: Record<string, number> = {};
  if (process.env.HEADLESS_DRY_RUN !== "1") {
    for (let index = 0; index < results.length; index += 10) {
      const response = await fetch(`${baseUrl}/api/internal/discovery/headless-results`, {
        method: "POST", headers, body: JSON.stringify({ results: results.slice(index, index + 10) }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`headless-results -> HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      const { outcomes: batch } = await response.json() as { outcomes: Array<{ outcome: string }> };
      for (const { outcome } of batch) outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    }
  }
  const summary = `headless: rendered=${results.length}/${rows.length} withBoard=${results.filter((r) => r.evidenceUrls.length).length} ` +
    `structured=${results.filter((r) => r.structuredUrl).length} outcomes=${JSON.stringify(outcomes)}`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
}

if (process.argv[1] && /headless-detect\.ts$/.test(process.argv[1])) {
  main().catch((error) => { console.error(error); process.exit(1); });
}
