import { expect, test, type APIRequestContext } from "@playwright/test";
import { forecastNextRoles } from "../lib/radar/next-roles";

const token = process.env.INGEST_TOKEN || "e2e-local-token";
const auth = { Authorization: `Bearer ${token}` };
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const SEED = { name: "Alder Next Seed", domain: "alder-next-seed.dev", round: "seed" };
const SERIES_B = { name: "Birch Next Series B", domain: "birch-next-series-b.dev", round: "series_b" };

const raise = (company: typeof SEED, overrides: Record<string, unknown> = {}) => ({
  companyName: company.name, companyDomain: company.domain, roundType: company.round, roundInferred: false,
  amountUsd: 6_000_000, announcedOn: today, sourceKind: "news", sourceUrl: "https://example.com/feed",
  evidenceUrl: "https://example.com/story", investors: [], industry: "Software", region: "CA", country: "US", confidence: 70,
  ...overrides,
});

function tracker(company: typeof SEED) {
  return {
    companyDomain: company.domain, companyName: company.name, modelVersion: "e2e",
    expected: { status: "hiring" },
    roles: forecastNextRoles([
      { id: `job_ashby_${company.domain}_1`, title: "Account Executive", publishedAt: daysAgo(20), closedAt: null },
      { id: `job_ashby_${company.domain}_2`, title: "Senior Account Executive", publishedAt: daysAgo(30), closedAt: null },
    ], "Artificial Intelligence", new Date()),
    ghost: { score: null },
  };
}

async function post(request: APIRequestContext, kind: string, records: unknown[]) {
  return request.post("/api/internal/radar/import", {
    headers: auth,
    data: { kind, run_key: `e2e-next-roles-${kind}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`, records },
  });
}

async function clearNextCopy(request: APIRequestContext) {
  const response = await request.post("/api/internal/home-copy", { headers: auth, data: { name: "next-by-round" } });
  expect(response.status()).toBe(200);
}

test.describe.configure({ mode: "serial" });

test.describe("likely next roles by round", () => {
  test.beforeAll(async ({ request }) => {
    const probe = await post(request, "raises", []);
    test.skip(probe.status() === 503 || probe.status() === 401, "Set INGEST_TOKEN for the dev server to seed radar data.");
    await clearNextCopy(request);
    expect((await post(request, "raises", [
      raise(SEED), raise(SERIES_B, { amountUsd: 40_000_000 }),
    ])).status()).toBe(202);
    expect((await post(request, "trackers", [tracker(SEED), tracker(SERIES_B)])).status()).toBe(202);
    await clearNextCopy(request);
    const api = await (await request.get("/api/v1/raises?days=30&limit=100")).json();
    const alder = api.data.raises.find((row: { company_name: string }) => row.company_name === SEED.name);
    expect(alder, "Alder's raise must be in the API list").toBeDefined();
    expect(alder.likely_next_roles, "Alder's raise must keep its domain and join its tracker forecast").not.toBeNull();
  });

  test("/raises shows the block, switches round, opens the guess panel, and hides during a search", async ({ page, request }) => {
    await clearNextCopy(request);
    await page.goto("/raises");
    const section = page.locator("section.rb-next");
    await expect(section).toBeVisible();
    await expect(section.getByRole("heading", { level: 2, name: "Just raised. Likely to hire next." })).toBeVisible();
    const group = section.getByRole("group", { name: "Choose a round" });
    await expect(group).toBeVisible();
    await expect(group.getByRole("button")).toHaveText(["Seed", "Series A", "Series B", "Series C", "D or later"]);
    const seed = group.getByRole("button", { name: "Seed", exact: true });
    const seriesB = group.getByRole("button", { name: "Series B", exact: true });
    await expect(seed).toHaveAttribute("aria-pressed", "true");
    await expect(seriesB).toHaveAttribute("aria-pressed", "false");
    await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);

    const companies = section.locator(".rb-next-company");
    const seedCompany = companies.filter({ hasText: SEED.name });
    await expect(seedCompany).toHaveCount(1);
    await expect(seedCompany.locator(".nx-say")).toContainText(SEED.name);
    await expect(seedCompany.locator(".nx-say")).toContainText("raised");

    await expect(async () => {
      await seriesB.click();
      await expect(seriesB).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
      await expect(companies.filter({ hasText: SERIES_B.name }).locator(".nx-say")).toContainText(SERIES_B.name, { timeout: 1000 });
    }).toPass();
    await expect(seed).toHaveAttribute("aria-pressed", "false");
    const seriesBCompany = companies.filter({ hasText: SERIES_B.name });
    await expect(seriesBCompany).toHaveCount(1);
    const say = seriesBCompany.locator(".nx-say");
    await expect(say).toContainText(SERIES_B.name);
    await expect(say).toContainText("raised");
    await expect(say).toContainText("It may hire across");
    await expect(say).toContainText("sales");
    await expect(companies.filter({ hasText: SEED.name })).toBeHidden();

    await expect(section.locator(".rb-next-foot")).toContainText("Our guess");
    const info = section.getByRole("button", { name: "How we made this guess" });
    const panel = section.locator("#rb-next-pop");
    await expect(panel).toBeHidden();
    await expect(async () => {
      await info.click();
      await expect(panel).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(panel).toContainText(`${SERIES_B.name}:`);
    await expect(panel).toContainText("These are types of role for the next 30 days, from each company's own job board. They are not open jobs.");
    await expect(panel.getByRole("link", { name: "How we test this" })).toHaveAttribute("href", "/how-it-works#next-roles");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    await page.goto("/raises?q=something");
    await expect(page.locator("section.rb-next")).toHaveCount(0);
  });

  test("home block shows one company as a sentence, opens the guess panel, and stops changing after a round is picked", async ({ page, request }) => {
    await clearNextCopy(request);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/Search .*open roles at/);
    const block = page.locator(".mo-raised.mo-next");
    const face = block.locator(".nx-face.is-on");
    await expect(block).toBeVisible();
    await expect(block.getByRole("heading", { level: 2, name: "Just raised. Likely to hire next." })).toBeVisible();
    const group = block.getByRole("group", { name: "Choose a round" });
    await expect(group).toBeVisible();
    await expect(group.getByRole("button")).toHaveText(["Seed", "A", "B", "C", "D+"]);
    for (const name of ["Seed", "Series A", "Series B", "Series C", "D or later"]) {
      await expect(group.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", /^(true|false)$/);
    }

    const seriesB = group.getByRole("button", { name: "Series B", exact: true });
    await expect(async () => {
      await seriesB.click();
      await expect(seriesB).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
      await expect(face.locator(".nx-say")).toContainText(SERIES_B.name, { timeout: 1000 });
    }).toPass();
    const say = face.locator(".nx-say");
    await expect(say).toContainText(SERIES_B.name);
    await expect(say).toContainText("raised");
    await expect(say).toContainText("It may hire across");
    await expect(say).toContainText("sales");
    await expect(face.locator("a.nx-co")).toHaveAttribute("href", `/raises?q=${encodeURIComponent(SERIES_B.name)}`);
    await expect(block.locator(".nx-guess")).toBeVisible();
    await expect(block.locator(".nx-guess")).toContainText("Our guess");

    const info = block.getByRole("button", { name: "How we made this guess" });
    const panel = block.locator("#nx-pop");
    await expect(panel).toBeHidden();
    await expect(async () => {
      await info.click();
      await expect(panel).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(panel).toContainText("Why this guess:");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    await page.waitForTimeout(9_000);
    await expect(seriesB).toHaveAttribute("aria-pressed", "true");
    await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
    await expect(face.locator(".nx-say")).toContainText(SERIES_B.name);
  });

  test.describe("at phone width", () => {
    test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

    test("home and raises fit the phone width and keep the sentence inside the block", async ({ page, request }) => {
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 });
        await clearNextCopy(request);
        await page.goto("/");
        const block = page.locator(".mo-raised.mo-next");
        await expect(block).toBeVisible();
        const home = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
        expect(home.scrollWidth, `home at ${width}px`).toBeLessThanOrEqual(home.innerWidth);
        const say = page.locator(".nx-face.is-on .nx-say");
        await expect(say).toBeVisible();
        const sayBox = await say.boundingBox();
        const blockBox = await block.boundingBox();
        expect(sayBox, `home sentence at ${width}px`).not.toBeNull();
        expect(blockBox, `home block at ${width}px`).not.toBeNull();
        expect(sayBox!.y + sayBox!.height, `sentence bottom at ${width}px`).toBeLessThanOrEqual(blockBox!.y + blockBox!.height + 1);

        await clearNextCopy(request);
        await page.goto("/raises");
        await expect(page.locator("section.rb-next")).toBeVisible();
        const raises = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
        expect(raises.scrollWidth, `raises at ${width}px`).toBeLessThanOrEqual(raises.innerWidth);
      }
    });
  });
});
