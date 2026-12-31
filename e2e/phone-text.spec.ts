import { expect, test } from "@playwright/test";

// The sentences of the phone home page are not cut, at four phone widths and with larger text.
// A long job title or company name in a list can still end with "...". The figures are not in the list: their cards move sideways.
const TEXTS = ".hero-sub, .hero-agent .hc-phone, .sg-head h2, .sg-head > p, .sec-head h2, .sec-head p, .lo-all > span, .lo-all > u, .ff-full, .nj-all, .cl-all";
const WIDTHS = [320, 360, 390, 430];

for (const width of WIDTHS) for (const larger of [false, true]) {
  test(`no sentence is cut at ${width} px${larger ? " with larger text" : ""}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.goto("/");
    // Larger system text: the text of the sections is 30% larger.
    if (larger) await page.addStyleTag({ content: `:is(${TEXTS}) { font-size: 130% !important; }` });
    const cut = await page.evaluate((selector) => [...document.querySelectorAll<HTMLElement>(selector)].flatMap((item) => {
      if (!item.getClientRects().length) return [];
      const style = getComputedStyle(item), box = item.getBoundingClientRect();
      const reasons = [
        style.webkitLineClamp !== "none" && "line clamp",
        style.textOverflow === "ellipsis" && style.whiteSpace === "nowrap" && "ellipsis",
        item.scrollHeight > item.clientHeight + 1 && style.overflowY !== "visible" && "cut below",
        item.scrollWidth > item.clientWidth + 1 && style.overflowX !== "visible" && "cut at the side",
        (box.left < -1 || box.right > innerWidth + 1) && "out of the window",
      ].filter(Boolean);
      return reasons.length ? [`${item.className || item.tagName}: ${reasons.join(", ")}: ${item.textContent?.slice(0, 50)}`] : [];
    }), TEXTS);
    expect(cut).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await context.close();
  });
}

test("What to Look Out For has short text and an i button with the long text", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto("/");
  const section = page.locator("#old-jobs");
  test.skip((await section.locator(".lo-all").count()) === 0, "No figures in this local dataset.");
  await expect(section.locator(".lo-text p.t-phone")).toContainText("There can be a good reason.");
  await expect(section.locator(".lo-text p.t-wide").first()).toBeHidden();
  await expect(section.getByRole("link", { name: "How we count" })).toBeVisible();
  const hint = section.getByRole("button", { name: "What do these counts show?" });
  await hint.focus();
  await expect(section.getByRole("tooltip")).toContainText("job boards that we could check");
  await context.close();
});
