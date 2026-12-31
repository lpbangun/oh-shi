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

  test("/raises shows the block for the first round with a company, switches round, and hides it during a search", async ({ page, request }) => {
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

    const cards = section.locator("ul.rb-next-cards > li");
    const seedCard = cards.filter({ hasText: SEED.name });
    await expect(seedCard).toHaveCount(1);
    await expect(seedCard.locator(".rb-next-co b")).toHaveText(SEED.name);
    await expect(seedCard.locator("p.rb-next-why")).toHaveText("Why: 2 new sales jobs in the last 90 days");

    const laterCard = cards.filter({ hasText: SERIES_B.name });
    await expect(async () => {
      await seriesB.click();
      await expect(seriesB).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
      await expect(laterCard).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(seed).toHaveAttribute("aria-pressed", "false");
    await expect(laterCard).toHaveCount(1);
    await expect(laterCard.locator(".rb-next-co b")).toHaveText(SERIES_B.name);
    const roles = laterCard.locator("ul.rb-next-roles li");
    await expect(roles.first().locator("b")).toHaveText("Sales");
    await expect(roles.first().locator("span")).toHaveText(/about \d+%|under 5%|50% or more/);
    await expect(laterCard.locator("p.rb-next-why")).toHaveText("Why: 2 new sales jobs in the last 90 days");
    await expect(cards.filter({ hasText: SEED.name })).toBeHidden();

    await page.goto("/raises?q=something");
    await expect(page.locator("section.rb-next")).toHaveCount(0);
  });

  test("home block shows the heading, puts the picked company first when a round is chosen, and stops changing", async ({ page, request }) => {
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
    const item = face.locator(".nx-item").filter({ hasText: SERIES_B.name });
    await expect(async () => {
      await seriesB.click();
      await expect(seriesB).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
      await expect(item.locator("a.nx-co b")).toHaveText(SERIES_B.name, { timeout: 1000 });
    }).toPass();
    await expect(item.locator("a.nx-co b")).toHaveText(SERIES_B.name);
    const roles = item.locator("ul.nx-roles li");
    await expect(roles.first().locator("b")).toHaveText("Sales");
    await expect(roles.first().locator("span")).toHaveText(/about \d+%|under 5%|50% or more/);
    await expect(item.locator("p.nx-why")).toHaveText("Why: 2 new sales jobs in the last 90 days");

    await page.waitForTimeout(8_000);
    await expect(seriesB).toHaveAttribute("aria-pressed", "true");
    await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
    await expect(item.locator("a.nx-co b")).toHaveText(SERIES_B.name);
  });

  test.describe("at phone width", () => {
    test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

    test("home and raises fit the phone width", async ({ page, request }) => {
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 });
        await clearNextCopy(request);
        await page.goto("/");
        await expect(page.locator(".mo-raised.mo-next")).toBeVisible();
        const home = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
        expect(home.scrollWidth, `home at ${width}px`).toBeLessThanOrEqual(home.innerWidth);

        await clearNextCopy(request);
        await page.goto("/raises");
        await expect(page.locator("section.rb-next")).toBeVisible();
        const raises = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
        expect(raises.scrollWidth, `raises at ${width}px`).toBeLessThanOrEqual(raises.innerWidth);
      }
    });
  });
});
