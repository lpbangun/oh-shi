import { expect, test, type APIRequestContext } from "@playwright/test";

const token = process.env.INGEST_TOKEN || "e2e-local-token";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const statement = (id: string, handle: string, name: string, over = {}) => ({
  id, url: `https://x.com/${handle}/status/${id}`, personName: name, personHandle: handle, personTitle: "Founder", companyName: `${name} Labs`,
  companyDomain: null, roles: ["Product engineer"], unpostedRoles: [], contact: "dm", postedAt: daysAgo(3), boardStatus: "posted",
  boardUrl: "https://jobs.ashbyhq.com/example", boardRoleCount: 12, boardCheckedAt: daysAgo(0), ...over,
});

const names = ["Avery Pine", "Blake Meadow", "Casey Harbor", "Drew Summit", "Emery Grove", "Finley Crest", "Gray Birch", "Harper Vale", "Indigo Reed"];

async function seed(request: APIRequestContext) {
  const run = `${Date.now()}`;
  const records = names.map((name, index) => {
    const handle = `e2e_ph${run.slice(-7)}_${index}`;
    const id = `94${run}${index}`;
    return statement(id, handle, name, { postedAt: daysAgo(3 + index) });
  });
  const stored = await request.post("/api/internal/people", {
    headers: { Authorization: `Bearer ${token}` },
    data: { kind: "statements", records },
  });
  expect(stored.status()).toBe(202);
}

test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

test("on a phone the signals show four at a time", async ({ page, request }) => {
  await seed(request);
  await page.goto("/");
  const signals = page.locator("#signals");
  const cards = signals.locator(".sg-card");
  await expect(cards).toHaveCount(4);
  for (let index = 0; index < 4; index++) await expect(cards.nth(index)).toBeVisible();
  await expect(signals.locator(".sg-ctl span")).toContainText("1–4 of");
  await expect(signals.getByRole("button", { name: "Previous four signals" })).toBeVisible();
  await expect(signals.getByRole("button", { name: "Next four signals" })).toBeVisible();
  await signals.getByRole("button", { name: "Next four signals" }).click();
  await expect(signals.locator(".sg-ctl span")).toContainText("5–8 of");
  const height = await signals.evaluate((element) => element.getBoundingClientRect().height);
  expect(height).toBeLessThanOrEqual(700);
});

test.describe("a wide window", () => {
  test.use({ viewport: { width: 1280, height: 720 }, hasTouch: false, isMobile: false });

  test("the signals show five at a time", async ({ page, request }) => {
    await seed(request);
    await page.goto("/");
    await expect(page.locator("#signals .sg-ctl span")).toContainText("1–5 of");
  });
});
