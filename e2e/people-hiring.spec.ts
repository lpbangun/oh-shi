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
      statement("900000000000000001", "e2e_posted", "Pia Posted", { personTitle: "VP Engineering", poster: "manager" }),
      statement("900000000000000002", "e2e_unposted", "Uma Unposted", { boardStatus: "unposted", unpostedRoles: ["Product engineer"], postedAt: daysAgo(0), place: "New York" }),
      statement("900000000000000003", "e2e_old", "Otto Old", { postedAt: daysAgo(20) }),
    ] },
  });
  expect(stored.status()).toBe(202);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Search .*open roles at/);
  const jobs = page.locator("#postings");
  await expect(jobs.getByRole("heading", { level: 2 })).toContainText(/^New jobs/);
  await expect(jobs.getByRole("link", { name: /^See all .*open jobs/ })).toHaveAttribute("href", "/postings");

  // The newest post comes first, and the card says when no job board shows the role.
  const signals = page.getByRole("region", { name: "Early signals" });
  await expect(signals).toContainText(/\d+ compan(y|ies) where a person wrote on/);
  const cards = signals.locator(".sg-card");
  await expect(cards.first()).toContainText("Uma Unposted");
  await expect(cards.first()).toContainText("Not on the job board");
  await expect(cards.first()).toContainText("Hiring: Product engineer in New York");
  await expect(cards.first().getByRole("link", { name: "Message Uma on X" })).toHaveAttribute("href", "https://x.com/e2e_unposted");

  // X's script loads only after the visitor asks for the post, and a blocked script still leaves the link.
  let asked = 0;
  await page.route("https://platform.twitter.com/**", (route) => { asked += 1; return route.abort(); });
  expect(await page.locator('script[src*="twitter"], iframe[src*="linkedin"]').count()).toBe(0);
  await page.waitForLoadState("networkidle"); // before the script is ready, the link opens the post itself
  await cards.first().getByRole("link", { name: "See the post by Uma Unposted" }).click();
  const view = page.getByRole("dialog", { name: "The post by Uma Unposted" });
  await expect(view.getByRole("status")).toContainText("did not load");
  await expect(view.getByRole("link", { name: "Open the post on X" })).toHaveAttribute("href", "https://x.com/e2e_unposted/status/900000000000000002");
  expect(asked).toBe(1);
  await view.getByRole("button", { name: "Close" }).click();
  await expect(view).toBeHidden();
  // The picture shows an arrow to the post, and a click on the picture opens it.
  // A phone shows the signals as short rows without a picture.
  const picture = cards.first().locator(".sg-pic");
  if (await picture.isVisible()) {
    await picture.hover({ force: true });
    await expect(picture.locator(".sg-go")).toHaveCSS("opacity", "1");
    await picture.click({ force: true });
    await expect(view).toBeVisible();
    await view.getByRole("button", { name: "Close" }).click();
    await expect(view).toBeHidden();
  }
  const pia = cards.filter({ hasText: "Pia Posted" });
  await expect(pia).toHaveCount(1);
  await expect(pia).not.toContainText("Not on the job board");
  await expect(pia).toContainText("Runs the team. Asks for messages");
  await expect(pia).not.toContainText(/Also listed|Not checked/);
  await expect(pia.getByRole("link", { name: "See the job posting of Pia Posted Labs" })).toHaveAttribute("href", "https://jobs.ashbyhq.com/example");
  await expect(signals).not.toContainText("Otto Old");

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const results = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
});
