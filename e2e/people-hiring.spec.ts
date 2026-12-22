import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const token = process.env.INGEST_TOKEN || "e2e-local-token";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const statement = (id: string, handle: string, name: string, over = {}) => ({
  id, url: `https://x.com/${handle}/status/${id}`, personName: name, personHandle: handle, personTitle: "Founder", companyName: `${name} Labs`,
  companyDomain: null, roles: ["Product engineer"], unpostedRoles: [], contact: "dm", postedAt: daysAgo(2), boardStatus: "posted",
  boardUrl: "https://jobs.ashbyhq.com/example", boardRoleCount: 12, boardCheckedAt: daysAgo(0), ...over,
});

test("the home page leads with people who said they are hiring, unposted roles first", async ({ page, request }) => {
  const denied = await request.post("/api/internal/people", { data: { kind: "statements", records: [] } });
  expect(denied.status()).toBe(401);
  const stored = await request.post("/api/internal/people", {
    headers: { Authorization: `Bearer ${token}` },
    data: { kind: "statements", records: [
      statement("900000000000000001", "e2e_posted", "Pia Posted"),
      statement("900000000000000002", "e2e_unposted", "Uma Unposted", { boardStatus: "unposted", unpostedRoles: ["Product engineer"], postedAt: daysAgo(9) }),
      statement("900000000000000003", "e2e_old", "Otto Old", { postedAt: daysAgo(20) }),
    ] },
  });
  expect(stored.status()).toBe(202);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/\d+ (person|people) said they are hiring in the last 14 days/);
  const list = page.locator("#people");
  const unposted = list.getByRole("region", { name: "Unposted roles" });
  await expect(unposted).toContainText("Uma Unposted");
  await expect(unposted).not.toContainText("Pia Posted");
  await expect(unposted.getByRole("link", { name: "Open the post by Uma Unposted at Uma Unposted Labs" })).toHaveAttribute("href", "https://x.com/e2e_unposted/status/900000000000000002");
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  if (await more.count()) {
    await expect(async () => {
      if (await more.count()) await more.click();
      await expect(more).toHaveCount(0, { timeout: 1000 });
    }).toPass();
  }
  await expect(list).toContainText("Pia Posted");
  await expect(list).not.toContainText("Otto Old");

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const results = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
});
