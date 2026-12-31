import { expect, test, type Page } from "@playwright/test";

async function openHome(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/open roles at/i);
}

test("the header GitHub link fits at 1280 px and at 375 px, and the footer link keeps its text", async ({ page }) => {
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await openHome(page);
    const link = page.getByRole("banner").getByRole("link", { name: "Open source on GitHub" });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "https://github.com/lpbangun/oh-shi");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noreferrer");
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(40);
    expect(box!.height).toBeGreaterThanOrEqual(40);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    if (width === 375) {
      const menu = page.getByRole("banner").locator("summary");
      await expect(menu).toBeVisible();
      const menuBox = await menu.boundingBox();
      expect(menuBox).not.toBeNull();
      expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(width);
    }
    const footer = page.locator("footer").getByRole("link", { name: "Open source on GitHub" });
    await expect(footer).toBeVisible();
    await expect(footer).toHaveText("Open source on GitHub");
  }
});

test("the old hero line is gone and the note has no Left: or Right:", async ({ page }) => {
  await openHome(page);
  await expect(page.locator(".hero-key")).toHaveCount(0);
  const hero = page.locator(".hero");
  await expect(hero).not.toContainText("Left:");
  await expect(hero).not.toContainText("Right:");
  await expect(hero.locator(".sr-only")).toContainText(/each square is one open role/);
});

test("the signal arrows stop at the first and the last page, and the automatic turn goes round", async ({ page, request }) => {
  // Older than the posts of people-hiring.spec.ts, which expects its own ones first.
  const records = Array.from({ length: 11 }, (_, index) => ({
    id: `9000000000000001${index + 10}`, url: `https://x.com/e2e_arrow${index}/status/9000000000000001${index + 10}`, personName: `Ari Arrow${index}`,
    personHandle: `e2e_arrow${index}`, personTitle: "Founder", companyName: `Arrow ${index} Labs`, companyDomain: null, roles: ["Product engineer"], unpostedRoles: [],
    contact: "dm", postedAt: new Date(Date.now() - (4 * 86_400_000 + index * 3_600_000)).toISOString(), boardStatus: "posted",
    boardUrl: "https://jobs.ashbyhq.com/example", boardRoleCount: 12, boardCheckedAt: new Date().toISOString(),
  }));
  const stored = await request.post("/api/internal/people", {
    headers: { Authorization: `Bearer ${process.env.INGEST_TOKEN || "e2e-local-token"}` }, data: { kind: "statements", records },
  });
  expect(stored.status()).toBe(202);

  const signals = page.getByRole("region", { name: "Early signals" });
  const prev = signals.getByRole("button", { name: /^Previous \w+ signals$/ });
  const next = signals.getByRole("button", { name: /^Next \w+ signals$/ });
  const range = signals.locator(".sg-ctl span");
  // Fewer signals fit on a phone (SignalsDeck.tsx).
  const size = page.viewportSize()!.width <= 720 ? 4 : 5;
  // The home page can still show its saved copy for a moment.
  await expect(async () => {
    await openHome(page);
    await expect(range).toHaveText(new RegExp(`^1–${size} of (1[1-9]|[2-9]\\d)$`), { timeout: 1000 });
  }).toPass();
  const first = (await range.textContent())!;
  const pages = Math.ceil(Number(first.match(/of (\d+)/)![1]) / size);
  await expect(prev).toBeDisabled();
  await expect(next).toBeEnabled();
  // Retried: a click before the page's script is ready does nothing.
  await expect(async () => {
    await next.click();
    await expect(range).not.toHaveText(first, { timeout: 1000 });
  }).toPass();
  await expect(prev).toBeEnabled();
  for (let index = 0; index < pages && await next.isEnabled(); index += 1) await next.click();
  await expect(next).toBeDisabled();
  await expect(prev).toBeFocused();
  await signals.locator(".sg-time").dispatchEvent("animationend");
  await expect(range).toHaveText(first);
  await expect(prev).toBeDisabled();
});
