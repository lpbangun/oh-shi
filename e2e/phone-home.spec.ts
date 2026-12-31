import { expect, test } from "@playwright/test";

const token = process.env.INGEST_TOKEN || "e2e-local-token";
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const statement = (id: string, handle: string, name: string, over = {}) => ({
  id, url: `https://x.com/${handle}/status/${id}`, personName: name, personHandle: handle, personTitle: "Founder", companyName: `${name} Labs`,
  companyDomain: null, roles: ["Product engineer"], unpostedRoles: [], contact: "dm", postedAt: daysAgo(2), boardStatus: "posted",
  boardUrl: "https://jobs.ashbyhq.com/example", boardRoleCount: 12, boardCheckedAt: daysAgo(0), ...over,
});

const raise = (overrides: Record<string, unknown> = {}) => ({
  companyName: "Phone Layout Labs", companyDomain: "phonelayout.example.com", roundType: "seed", roundInferred: false,
  amountUsd: 4_000_000, announcedOn: today, sourceKind: "news", sourceUrl: "https://example.com/feed",
  evidenceUrl: "https://example.com/story", investors: [], industry: "Software", region: "CA", country: "US", confidence: 70,
  ...overrides,
});

async function postRaise(request: import("@playwright/test").APIRequestContext, records: unknown[]) {
  return request.post("/api/internal/radar/import", {
    headers: { authorization: `Bearer ${token}` },
    data: { kind: "raises", run_key: `e2e-phone-home-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`, records },
  });
}

async function openHome(page: import("@playwright/test").Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/open roles at/i);
}

test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

test.beforeAll(async ({ request }) => {
  const stored = await request.post("/api/internal/people", {
    headers: { authorization: `Bearer ${token}` },
    data: { kind: "statements", records: [
      statement("910000000000000001", "e2e_phone_hire", "Quinn Phone", { personTitle: "VP Engineering", poster: "manager" }),
    ] },
  });
  expect(stored.status()).toBe(202);

  const probe = await postRaise(request, []);
  if (probe.status() === 503 || probe.status() === 401) return;
  expect(probe.status()).toBe(202);
  expect((await postRaise(request, [raise()])).status()).toBe(202);
});

test("the page is not wider than a 390 px window", async ({ page }) => {
  await openHome(page);
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(innerWidth).toBe(390);
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
});

test("the page is not wider than a 320 px window", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openHome(page);
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(innerWidth).toBe(320);
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
});

test("the home sections are in phone order", async ({ page }) => {
  await openHome(page);
  const selectors = ["section.hero", "#signals", "#postings", "#market", "#old-jobs", "#companies"];
  const sections = await page.evaluate((list) => list.flatMap((selector) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element || element.tagName !== "SECTION") return [];
    const rect = element.getBoundingClientRect();
    if (rect.height === 0) return [];
    return [{ selector, top: rect.top }];
  }), selectors);
  test.skip(sections.length < 2, "Fewer than two home sections are present in this dataset.");
  const byTop = [...sections].sort((a, b) => a.top - b.top).map((item) => item.selector);
  expect(byTop).toEqual(sections.map((item) => item.selector));
  for (let index = 1; index < sections.length; index += 1) {
    expect(sections[index].top).toBeGreaterThan(sections[index - 1].top);
  }
});

test("the bar hides the running line and keeps the stop button", async ({ page }) => {
  await openHome(page);
  const pause = page.locator(".tk-pause");
  test.skip((await pause.count()) === 0, "No latest updates in the bar, so there is no stop button to check.");
  // The button stops the company rows under the search, so it shows only when they are there.
  if (await page.locator(".hero-track").count()) await expect(pause).toBeVisible(); else await expect(pause).toBeHidden();
  await expect(page.locator(".tk-view")).toHaveCount(1);
  await expect(page.locator(".tk-view")).toBeHidden();
});

test("the agent bar is above the company rows and ends in the first screen", async ({ page }) => {
  await openHome(page);
  const hero = page.locator("section.hero");
  const agent = hero.locator(".hero-agent");
  await expect(agent).toBeVisible();
  const agentBottom = await agent.evaluate((element) => element.getBoundingClientRect().bottom);
  expect(agentBottom).toBeLessThanOrEqual(700);
  const drift = hero.locator(".hero-drift");
  if ((await drift.count()) > 0) {
    const [agentTop, driftTop] = await Promise.all([
      agent.evaluate((element) => element.getBoundingClientRect().top),
      drift.evaluate((element) => element.getBoundingClientRect().top),
    ]);
    expect(agentTop).toBeLessThan(driftTop);
  }
});

test("What to Look Out For shows two columns and no picture", async ({ page }) => {
  await openHome(page);
  const section = page.locator("section#old-jobs");
  test.skip((await section.count()) === 0, "No What to Look Out For section in this dataset.");
  const blocks = section.locator(".lo-block");
  test.skip((await blocks.count()) < 2, "What to Look Out For has fewer than two blocks in this dataset.");
  await expect(blocks.first()).toBeVisible();
  const tops = await blocks.evaluateAll((elements) => elements.slice(0, 2).map((element) => element.getBoundingClientRect().top));
  expect(Math.abs(tops[0] - tops[1])).toBeLessThanOrEqual(1);
  await expect(section.locator(".lo-pic").filter({ visible: true })).toHaveCount(0);
});

test("the figures scroll sideways and stay shorter than the window", async ({ page }) => {
  await openHome(page);
  const market = page.locator("section#market");
  test.skip((await market.count()) === 0, "No figures section in this dataset.");
  await expect(market).toBeVisible();
  const { scrollWidth, clientWidth, height } = await market.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    height: element.getBoundingClientRect().height,
  }));
  expect(scrollWidth).toBeGreaterThan(clientWidth);
  expect(height).toBeLessThanOrEqual(700);
});

test("early signals fit on one phone screen", async ({ page }) => {
  await openHome(page);
  const signals = page.locator("section#signals");
  test.skip((await signals.count()) === 0, "No early signals section in this dataset.");
  await expect(signals).toBeVisible();
  const height = await signals.evaluate((element) => element.getBoundingClientRect().height);
  expect(height).toBeLessThanOrEqual(700);
});
