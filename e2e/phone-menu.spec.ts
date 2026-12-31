import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

const menu = (page: Page) => page.locator("details.hb-menu");
const summary = (page: Page) => menu(page).locator("summary");

async function ensureMenuOpen(page: Page) {
  const details = menu(page);
  const toggle = summary(page);
  if (await details.evaluate((node) => (node as HTMLDetailsElement).open)) {
    await toggle.click();
    await expect(details).toHaveJSProperty("open", false);
  }
  await toggle.click();
  await expect(details).toHaveJSProperty("open", true);
}

test("the phone menu lists What to Look Out For and closes when the person leaves it", async ({ page }) => {
  await page.goto("/");
  const details = menu(page);
  await expect(summary(page)).toBeVisible();

  await ensureMenuOpen(page);
  const lookOut = details.getByRole("link", { name: "What to Look Out For" });
  await expect(lookOut).toBeVisible();
  await expect(lookOut).toHaveAttribute("href", "/#old-jobs");
  await expect(page.locator('.hb-nav a[href="/#old-jobs"]')).toHaveCount(0);

  await expect(async () => {
    await ensureMenuOpen(page);
    await page.keyboard.press("Escape");
    await expect(details).toHaveJSProperty("open", false, { timeout: 1000 });
    await expect(summary(page)).toBeFocused({ timeout: 1000 });
  }).toPass();

  await expect(async () => {
    await ensureMenuOpen(page);
    // A point at the left edge of the first screen: the open menu covers the headline.
    await page.mouse.click(6, 300);
    await expect(details).toHaveJSProperty("open", false, { timeout: 1000 });
  }).toPass();

  await expect(async () => {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await ensureMenuOpen(page);
    // The scroll stops at each section, so the scroll goes to the next one.
    await page.evaluate(() => window.scrollTo({ top: window.innerHeight, behavior: "instant" }));
    await expect(details).toHaveJSProperty("open", false, { timeout: 1000 });
  }).toPass();
});
