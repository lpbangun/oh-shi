import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

test("New jobs on the home page shows five rows per page on a phone", async ({ page, request }) => {
  await page.goto("/");
  const section = page.locator("#postings");
  await expect(section.getByRole("heading", { level: 2 })).toContainText(/^New jobs/);
  const cards = section.locator(".nj-card");
  test.skip((await cards.count()) === 0, "No new jobs in this local dataset; seed jobs published in the last 7 days to check the phone list.");

  await expect.poll(() => section.locator(".nj-card:visible").count()).toBeLessThanOrEqual(5);

  const response = await request.get("/home-lists/jobs");
  expect(response.ok()).toBeTruthy();
  const full = await response.json() as Array<{ roles: Array<{ id: string }> }>;
  if (full.length <= 5) return;

  // A full page holds five rows, and the next page continues after them without a gap.
  await expect(cards).toHaveCount(5);
  const hrefs = () => section.locator(".nj-card:visible a[href^='/job/']").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  const first = await hrefs();
  expect(first).toHaveLength(5);

  const next = section.getByRole("button", { name: "Next page" });
  await expect(next).toBeEnabled();
  await next.click();
  await expect(cards).toHaveCount(Math.min(5, full.length - 5));
  const second = await hrefs();
  expect(second).toHaveLength(Math.min(5, full.length - 5));
  expect(second.some((href) => first.includes(href))).toBe(false);
});
