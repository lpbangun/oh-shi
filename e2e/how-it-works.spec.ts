import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("how it works", () => {
  test("explains sources, rules and gaps with live numbers", async ({ page, request }) => {
    await page.goto("/how-it-works");
    await expect(page.getByRole("heading", { level: 1, name: "How OH SHI works" })).toBeVisible();
    for (const id of ["path", "jobs", "freshness", "open", "counts", "signals", "raises", "scores", "next-roles", "gaps", "check"]) {
      await expect(page.locator(`section#${id} h2`)).toBeVisible();
      await expect(page.locator(`nav a[href="#${id}"]`)).toHaveCount(1);
    }
    const coverage = await (await request.get("/api/v1/coverage")).json();
    await expect(page.getByTestId("methods-strip")).toContainText(
      new Intl.NumberFormat("en-US").format(coverage.data.verifiedOpenJobs)
    );
  });

  test("shows no secret, internal route or raw error", async ({ request }) => {
    const html = await (await request.get("/how-it-works")).text();
    expect(html).not.toContain(process.env.INGEST_TOKEN || "e2e-local-token");
    expect(html).not.toMatch(/api\/internal|Bearer |sk-or-|_TOKEN|_API_KEY|too many subrequests|returned 429/i);
  });

  test("the old methodology address leads here", async ({ page }) => {
    await page.goto("/about");
    await expect(page).toHaveURL(/\/how-it-works$/);
  });

  test("fits the viewport and has no serious accessibility violations", async ({ page }) => {
    await page.goto("/how-it-works");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
  });
});
