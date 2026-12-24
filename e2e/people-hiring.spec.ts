import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const token = process.env.INGEST_TOKEN || "e2e-local-token";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const statement = (id: string, handle: string, name: string, over = {}) => ({
  id, url: `https://x.com/${handle}/status/${id}`, personName: name, personHandle: handle, personTitle: "Founder", companyName: `${name} Labs`,
  companyDomain: null, roles: ["Product engineer"], unpostedRoles: [], contact: "dm", postedAt: daysAgo(2), boardStatus: "posted",
  boardUrl: "https://jobs.ashbyhq.com/example", boardRoleCount: 12, boardCheckedAt: daysAgo(0), ...over,
});

test("search leads the home page; the people who said they are hiring and the new jobs sit below it", async ({ page, request }) => {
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
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Search .*open roles at/);
  const jobs = page.locator("#postings");
  await expect(jobs.getByRole("heading", { level: 2 })).toContainText(/^New jobs/);
  await expect(jobs.getByRole("link", { name: /^See all .*open jobs/ })).toHaveAttribute("href", "/postings");

  // A role that no job board shows comes first, and the card says so.
  const signals = page.getByRole("region", { name: "Early signals" });
  await expect(signals).toContainText(/\d+ compan(y|ies) where a person wrote on/);
  const cards = signals.locator(".sg-card");
  await expect(cards.first()).toContainText("Uma Unposted");
  await expect(cards.first()).toContainText("Not on the job board");
  await expect(cards.first().getByRole("link", { name: "Hiring: Product engineer" })).toHaveAttribute("href", "https://x.com/e2e_unposted/status/900000000000000002");
  const pia = cards.filter({ hasText: "Pia Posted" });
  await expect(pia).toHaveCount(1);
  await expect(pia).not.toContainText("Not on the job board");
  await expect(signals).not.toContainText("Otto Old");

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const results = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
});
