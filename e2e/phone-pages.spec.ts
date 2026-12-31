import { expect, test, type Page } from "@playwright/test";

// The phone view of /companies and of a company page: low rows, large tap targets, long lists folded.
test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

const fitsTheScreen = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
const height = async (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().height)));

test("the Companies page shows low rows on a phone, and a touch on a row opens the company", async ({ page }) => {
  await page.goto("/companies");
  await fitsTheScreen(page);
  await expect(page.locator(".ct-lede-phone")).toBeVisible();
  await expect(page.locator(".ct-lede-wide")).toBeHidden();
  for (const control of await height(page, ".ct-form :is(input[type='search'], select, button)")) expect(control).toBeGreaterThanOrEqual(44);
  expect((await height(page, ".ct-meta .a-chip"))[0]).toBeGreaterThanOrEqual(44);
  for (const link of await height(page, ".po-pager :is(.po-page, .a-btn)")) expect(link).toBeGreaterThanOrEqual(44);

  const rows = await height(page, ".ct-row");
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(row).toBeLessThanOrEqual(72);

  // A touch on the row, away from the name, opens the company page.
  const row = page.locator(".ct-row").first();
  const slug = await row.locator(".ct-name").getAttribute("href");
  const box = (await row.boundingBox())!;
  await page.touchscreen.tap(box.x + 30, box.y + box.height - 8);
  await expect(page).toHaveURL(new RegExp(`${slug}$`));
});

test("a touch on the number of open jobs opens the jobs of that company", async ({ page }) => {
  await page.goto("/companies?hiring=1");
  const row = page.locator(".ct-row").first();
  test.skip((await row.locator(".ct-open a").count()) === 0, "No company with open jobs in this local dataset.");
  const box = (await row.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width - 20, box.y + box.height - 8);
  await expect(page).toHaveURL(/\/postings\?company=/);
});

test("a company page folds its long lists on a phone, and one button opens each list", async ({ page }) => {
  await page.goto("/companies?hiring=1");
  const href = await page.locator(".ct-name").first().getAttribute("href");
  test.skip(!href, "No company in this local dataset.");
  await page.goto(href!);
  await fitsTheScreen(page);

  // The four tiles are two by two.
  const tiles = await page.locator(".co-tile").evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
  expect(tiles[0]).toBe(tiles[1]);
  expect(tiles[2]).toBeGreaterThan(tiles[0]);

  const card = page.locator(".co-evidence");
  await expect(card.locator("dl > .co-late").first()).toBeHidden();
  await expect(card).toContainText("Hiring signal total");
  await card.getByText("Show how the points add up").click();
  await expect(card.locator("dl > .co-late").first()).toBeVisible();

  const list = page.locator(".co-roles .co-list").first();
  const roles = await list.locator(".co-row").count();
  if (roles > 8) {
    await expect(list.locator(".co-row:visible")).toHaveCount(8);
    await list.locator(".co-phone-more summary").click();
    await expect(list.locator("> .co-row:visible")).toHaveCount(await list.locator("> .co-row").count());
  }
  for (const row of await height(page, ".co-roles .co-row:visible")) expect(row).toBeLessThanOrEqual(96);

  const trail = page.locator(".company-timeline");
  const records = await trail.locator("article").count();
  if (records > 5) {
    await expect(trail.locator("article:visible")).toHaveCount(5);
    await trail.locator(".co-phone-more summary").click();
    await expect(trail.locator("article:visible")).toHaveCount(records);
  }
});

test("a computer shows the full lists of a company page, without the phone buttons", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/companies?hiring=1");
  const href = await page.locator(".ct-name").first().getAttribute("href");
  test.skip(!href, "No company in this local dataset.");
  await page.goto(href!);
  await expect(page.locator(".co-phone-more:visible")).toHaveCount(0);
  await expect(page.locator(".co-evidence dl > .co-late").first()).toBeVisible();
  expect(await page.locator(".co-late:visible").count()).toBe(await page.locator(".co-late").count() - await page.locator("details:not([open]) .co-late").count());
});
