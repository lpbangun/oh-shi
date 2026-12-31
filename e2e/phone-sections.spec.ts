import { expect, test } from "@playwright/test";

// The home page on a phone: one section for each screen, and the parts that move by themselves.
test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

test("each section fills the screen and the scroll stops at each section", async ({ page }) => {
  await page.goto("/");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollSnapType)).toBe("y mandatory");
  const sections = await page.locator(".a-home > [data-screen]").evaluateAll((items) => items
    .map((item) => ({ id: item.id || "search", top: Math.round(item.getBoundingClientRect().top + scrollY), height: Math.round(item.getBoundingClientRect().height), snap: getComputedStyle(item).scrollSnapAlign }))
    .sort((a, b) => a.top - b.top));
  expect(sections[0].id).toBe("search");
  for (const section of sections) {
    expect(section.height, section.id).toBeGreaterThanOrEqual(700);
    expect(section.snap, section.id).toBe("start");
  }
  // The search fills the first screen: the next section starts below it.
  expect(sections[1].top).toBeGreaterThanOrEqual(700);
  // The figures come before What to Look Out For.
  const order = sections.map((section) => section.id);
  if (order.includes("market") && order.includes("old-jobs")) expect(order.indexOf("market")).toBeLessThan(order.indexOf("old-jobs"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("the agent box on the first screen has its phone words and tap targets of 44px", async ({ page }) => {
  await page.goto("/");
  const box = page.locator(".hero-agent .hc");
  await expect(box.locator(".hc-phone")).toHaveText("Let ChatGPT or Claude find jobs for you");
  await expect(box.locator(".hc-wide")).toBeHidden();
  for (const size of await box.locator(".hc-tabs button:visible").evaluateAll((items) => items.map((item) => item.getBoundingClientRect()).map((r) => [r.width, r.height]))) {
    expect(size[0]).toBeGreaterThanOrEqual(44);
    expect(size[1]).toBeGreaterThanOrEqual(44);
  }
  // Retried: a click before the page's script is ready does nothing.
  await expect(async () => {
    await box.getByRole("button", { name: "ChatGPT" }).click();
    await expect(box.locator(".hc-phone")).toHaveText("Let ChatGPT find jobs for you", { timeout: 1000 });
  }).toPass();
});

test("the new jobs show one choice, the way to all filters, and only rows that fit", async ({ page }) => {
  await page.goto("/");
  const section = page.locator("#postings");
  await expect(section.locator("h2 a.sec-go")).toHaveAttribute("href", "/postings");
  test.skip((await section.locator(".nj-card").count()) === 0, "No new jobs in this local dataset.");
  await expect(section.locator(".ff select:visible")).toHaveCount(1);
  await expect(section.getByRole("link", { name: "All filters" })).toHaveAttribute("href", "/postings");
  const list = (await section.locator(".nj-list").boundingBox())!;
  for (const card of await section.locator(".nj-card").all()) {
    const box = (await card.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(list.y + list.height + 1);
  }
  const all = (await section.locator(".nj-all").boundingBox())!;
  const top = await section.evaluate((item) => item.getBoundingClientRect().top + scrollY);
  expect(all.y + all.height).toBeLessThanOrEqual(top + 700);
});

test("the menu has a link to the new jobs", async ({ page }) => {
  await page.goto("/companies");
  await page.locator(".hb-menu summary").click();
  await expect(page.locator(".hb-menu nav").getByRole("link", { name: "New jobs today" })).toHaveAttribute("href", "/#postings");
});

test("the figures move to the next card by themselves, and a touch stops them", async ({ page }) => {
  await page.goto("/");
  const row = page.locator("#market");
  test.skip((await row.count()) === 0, "No figures in this local dataset.");
  await row.evaluate((item) => window.scrollTo({ top: item.getBoundingClientRect().top + scrollY, behavior: "instant" }));
  const left = () => row.evaluate((item) => Math.round(item.scrollLeft));
  expect(await left()).toBe(0);
  await expect.poll(left, { timeout: 9000 }).toBeGreaterThan(100);
  await row.dispatchEvent("pointerdown", { pointerType: "touch" });
  const held = await left();
  await page.waitForTimeout(7000);
  expect(Math.abs((await left()) - held)).toBeLessThan(40);
});

test("the agent box has the same margin on each side, and its words are on one line", async ({ page }) => {
  await page.goto("/");
  const box = page.locator(".hero-agent .hc");
  await expect(box.locator(".hc-say")).toHaveText("Opens Claude, ready to add.");
  for (const width of [320, 390]) for (const name of ["Claude", "ChatGPT", "Gemini"]) {
    await page.setViewportSize({ width, height: 700 });
    await box.getByRole("button", { name, exact: true }).click();
    const size = await box.evaluate((item) => {
      const bar = item.querySelector(".hc-bar")!.getBoundingClientRect(), go = item.querySelector(".hc-go")!.getBoundingClientRect(), say = item.querySelector<HTMLElement>(".hc-say")!;
      return { left: go.left - bar.left, right: bar.right - go.right, bottom: bar.bottom - go.bottom, sayLeft: say.getBoundingClientRect().left - bar.left, lines: Math.round(say.getBoundingClientRect().height / parseFloat(getComputedStyle(say).lineHeight)) };
    });
    expect(size, `${name} at ${width} px`).toEqual({ left: 12, right: 12, bottom: 12, sayLeft: 12, lines: 1 });
  }
});
