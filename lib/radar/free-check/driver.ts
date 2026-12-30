/**
 * PageDriver: how the free checks read a web page. Same interface over plain
 * HTTP, headless Chrome (Playwright) and a Camofox browser server, so the
 * checks never care which one runs. Pick with FREE_CHECK_DRIVER=fetch|playwright|camofox.
 */
import { browserEnv } from "../../browser-env.mjs";
import { readablePage } from "../../page-text";
import { boundedText, PublicWebSession, robotsAllows } from "../../public-web";
import { CamofoxDriver, camofoxConfigFromEnv } from "./camofox";
import { htmlToText } from "./text";

export type PageResult = { status: number; finalUrl: string; html: string; text: string };
export interface PageDriver {
  readonly name: string;
  get(url: string): Promise<PageResult>;
  close?(): Promise<void>;
}

export const FREE_CHECK_USER_AGENT = "OH-SHI/1.0 free-check (https://ohshi.work/about)";
export class RobotsDisallowed extends Error {
  constructor(url: string) { super(`robots.txt disallows ${url}`); }
}

const MAX_BYTES = 2_000_000;

export class FetchDriver implements PageDriver {
  readonly name = "fetch";
  constructor(private fetcher: typeof fetch = fetch, private userAgent = FREE_CHECK_USER_AGENT, private timeoutMs = 20_000) {}
  async get(url: string): Promise<PageResult> {
    const response = await this.fetcher(url, {
      headers: { "User-Agent": this.userAgent, Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5", "Accept-Language": "en-US,en;q=0.8" },
      redirect: "follow", signal: AbortSignal.timeout(this.timeoutMs),
    });
    const html = readablePage((await boundedText(response, 5 * MAX_BYTES)).slice(0, MAX_BYTES));
    return { status: response.status, finalUrl: response.url || url, html, text: htmlToText(html) };
  }
}

export type PlaywrightOptions = { channel?: string; executablePath?: string; userAgent?: string; /** Extra Chrome switches. */ args?: string[] };

/** Headless Chrome. In Actions use channel "chrome" (like headless-detect); locally pass an executable. */
export class PlaywrightDriver implements PageDriver {
  readonly name = "playwright";
  private browser: import("playwright-core").Browser | null = null;
  constructor(private options: PlaywrightOptions = {}) {}
  private async launch() {
    if (this.browser) return this.browser;
    const { chromium } = await import("playwright-core");
    this.browser = await chromium.launch(this.options.executablePath
      ? { env: browserEnv(), executablePath: this.options.executablePath, args: ["--no-sandbox", ...(this.options.args || [])] }
      : { env: browserEnv(), channel: this.options.channel || "chrome", args: ["--disable-dev-shm-usage", ...(this.options.args || [])] });
    return this.browser;
  }
  async get(url: string): Promise<PageResult> {
    const browser = await this.launch();
    const context = await browser.newContext({ userAgent: this.options.userAgent || FREE_CHECK_USER_AGENT, serviceWorkers: "block" });
    // A page can keep its own process busy, and then no step below ends by itself.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("page_too_slow")), 60_000); });
    const read = async (): Promise<PageResult> => {
      await context.route("**/*", (route) => ["image", "font", "media"].includes(route.request().resourceType()) ? route.abort() : route.continue());
      const page = await context.newPage();
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
      const html = readablePage((await page.content()).slice(0, MAX_BYTES));
      const text = await page.evaluate(() => document.body?.innerText || "").catch(() => htmlToText(html));
      return { status: response?.status() ?? 0, finalUrl: page.url(), html, text: text || htmlToText(html) };
    };
    try {
      return await Promise.race([read(), tooLong]);
    } finally {
      clearTimeout(timer);
      await Promise.race([context.close().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 10_000).unref())]);
    }
  }
  async close() { await this.browser?.close(); this.browser = null; }
}

/**
 * Wraps a driver with robots.txt. Hosts in `exempt` skip it: LinkedIn's robots
 * disallows every bot, so a public-page headcount read can only run with that
 * host exempted, which is the owner's explicit choice (see docs/radar.md).
 */
export class RobotsGuardedDriver implements PageDriver {
  private session: PublicWebSession;
  constructor(private inner: PageDriver, private options: { fetcher?: typeof fetch; userAgent?: string; exempt?: RegExp } = {}) {
    this.session = new PublicWebSession(options.fetcher || fetch, options.userAgent || FREE_CHECK_USER_AGENT);
  }
  get name() { return this.inner.name; }
  async get(url: string) {
    const parsed = new URL(url);
    if (!this.options.exempt?.test(parsed.hostname)) {
      let robots = "";
      try { robots = await this.session.robotsFor(parsed.origin); } catch { robots = ""; }
      if (!robotsAllows(robots, `${parsed.pathname}${parsed.search}`, this.options.userAgent || FREE_CHECK_USER_AGENT)) throw new RobotsDisallowed(url);
    }
    return this.inner.get(url);
  }
  close() { return this.inner.close?.() ?? Promise.resolve(); }
}

export type DriverEnv = Record<string, string | undefined>;
export const LINKEDIN_HOST = /(^|\.)linkedin\.com$/i;

export async function createDriver(env: DriverEnv, fetcher: typeof fetch = fetch): Promise<PageDriver> {
  const choice = (env.FREE_CHECK_DRIVER || "fetch").trim().toLowerCase();
  let inner: PageDriver;
  if (choice === "playwright") inner = new PlaywrightDriver({ channel: env.HEADLESS_CHANNEL || "chrome", executablePath: env.HEADLESS_EXECUTABLE || undefined });
  else if (choice === "camofox") {
    const config = camofoxConfigFromEnv(env);
    if (!config) throw new Error("FREE_CHECK_DRIVER=camofox needs CAMOFOX_URL");
    inner = new CamofoxDriver(config, fetcher);
  } else if (choice === "fetch") inner = new FetchDriver(fetcher);
  else throw new Error(`Unknown FREE_CHECK_DRIVER "${choice}" (fetch|playwright|camofox)`);
  return new RobotsGuardedDriver(inner, { fetcher, exempt: LINKEDIN_HOST });
}
