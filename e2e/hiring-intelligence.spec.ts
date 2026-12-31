import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const isMobile = (projectName: string) => projectName.startsWith("mobile");

async function openHome(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/open roles at/i);
}

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const blocking = results.violations.filter(({ impact }) =>
    impact === "serious" || impact === "critical"
  );
  const summary = blocking.map(({ id, impact, nodes }) => ({
    id,
    impact,
    targets: nodes.map((node) => node.target),
  }));
  expect(summary, JSON.stringify(summary, null, 2)).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test("the repository link is visible and keyboard accessible", async ({ page }) => {
  await page.goto("/how-it-works");
  for (const place of ["main", "footer"]) {
    const repositoryLink = page.locator(place).getByRole("link", { name: "Open source on GitHub" });
    await expect(repositoryLink).toBeVisible();
    await expect(repositoryLink).toHaveAttribute("href", "https://github.com/lpbangun/oh-shi");
    await repositoryLink.focus();
    await expect(repositoryLink).toBeFocused();
  }
});

test.describe("design A home", () => {
  test.beforeEach(async ({ page }) => {
    await openHome(page);
  });

  test("sections follow the agreed order", async ({ page }, testInfo) => {
    const tops: number[] = [];
    // On a phone What to Look Out For comes before the companies.
    for (const id of isMobile(testInfo.project.name) ? ["postings", "old-jobs", "companies"] : ["postings", "companies", "old-jobs"]) {
      const section = page.locator(`#${id}`);
      await expect(section).toHaveCount(1);
      tops.push(await section.evaluate((node) => node.getBoundingClientRect().top + window.scrollY));
    }
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    if (isMobile(testInfo.project.name)) {
      const market = await page.locator("#market").evaluate((node) => node.getBoundingClientRect().top + window.scrollY);
      expect(tops[0]).toBeLessThan(market);
    }
  });

  test("What to Look Out For: each number opens the list behind it", async ({ page }, testInfo) => {
    const section = page.locator("#old-jobs");
    if (isMobile(testInfo.project.name)) {
      expect(await page.locator("#companies .cl-list > li:visible").count()).toBeLessThanOrEqual(5);
    }
    test.skip((await section.locator("h2").count()) === 0, "No old jobs in this dataset");
    await page.locator("footer").getByRole("link", { name: "What to Look Out For" }).click();
    await expect(section.getByRole("heading", { name: "What to Look Out For" })).toBeInViewport();
    const dialog = page.getByRole("dialog");
    for (const all of await section.getByRole("button", { name: /See all/ }).all()) {
      await expect(async () => {
        await all.click({ timeout: 1000 });
        await expect(dialog).toBeVisible({ timeout: 1000 });
      }).toPass();
      await expect(dialog.getByRole("listitem").first()).toBeAttached();
      const count = Number((await all.locator("b").innerText()).replace(/\D/g, ""));
      await expect(dialog.getByRole("listitem")).toHaveCount(count);
      await expect(dialog.getByRole("heading")).toContainText(count.toLocaleString("en-US"));
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toBeHidden();
    }
  });

  test("the headline number is the total of the postings page", async ({ page, request }) => {
    const body = await (await request.get("/api/v1/dashboard/postings?limit=1")).json();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(`Search ${body.page.total.toLocaleString("en-US")} open roles`);
  });

  test("hero search opens a larger field and then the postings with the words applied", async ({ page }) => {
    const dialog = page.getByRole("dialog", { name: "Describe the job you want" });
    // Retried: a click that lands before hydration is a no-op.
    await expect(async () => {
      await page.getByRole("searchbox", { name: "Describe the job you want" }).click();
      await expect(dialog).toBeVisible({ timeout: 1000 });
    }).toPass();
    const field = dialog.getByRole("textbox", { name: "Describe the job you want" });
    await field.fill("remote sales jobs over $120K");
    await expect(dialog).toContainText("$120K");
    await field.press("Enter");
    await expect(page).toHaveURL(/\/postings\?q=remote/);
    await expect(page.getByTestId("postings-understood")).toContainText("$120K or more a year");
  });

  test("weekly chart switches between week and role family views", async ({ page }) => {
    const group = page.getByRole("group", { name: "Chart view" });
    const family = group.getByRole("button", { name: "Role family" });
    // Retried: a click that lands before hydration is a no-op.
    await expect(async () => {
      await family.click();
      await expect(family).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
    }).toPass();
    await group.getByRole("button", { name: "Week" }).click();
    await expect(group.getByRole("button", { name: "Week" })).toHaveAttribute("aria-pressed", "true");
  });

  test("who is hiring most links to company pages", async ({ page }) => {
    const first = page.locator("#companies a[href^='/company/']").first();
    test.skip((await first.count()) === 0, "No hiring companies in this dataset");
    const href = await first.getAttribute("href");
    await first.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("home has no serious accessibility violations and fits the viewport", async ({ page }) => {
    await expectNoHorizontalOverflow(page);
    await expectNoSeriousAxeViolations(page);
  });

  test("reduced motion stops the floating tiles", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const tiles = page.locator(".hero-tile");
    if ((await tiles.count()) === 0) return;
    const animation = await tiles.first().evaluate((element) => getComputedStyle(element).animationName);
    expect(animation).toBe("none");
  });
});

/** The extra filters stay closed until the reader opens them. */
async function openMore(page: Page) {
  const toggle = page.getByRole("button", { name: /^More filters/ });
  // Retried: a click that lands before hydration is a no-op.
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
  }).toPass();
}

/** Where a pay thumb sits inside the 300-step track, for mouse drags. */
function thumbX(box: { x: number; width: number }, value: number) {
  return box.x + 18 + (value / 300) * (box.width - 36);
}

test.describe("postings", () => {
  test("search, role type filter and the total agree with the API", async ({ page, request }) => {
    await page.goto("/postings");
    await expect(page.getByRole("heading", { level: 1, name: "Open jobs" })).toBeVisible();
    await expect(page.locator(".a-lede")).toHaveText("Open startup jobs in the US and Canada, read from each company's own job board.");
    const total = page.getByTestId("postings-total");
    await expect(total).toContainText(/\d/);

    const api = await request.get("/api/v1/dashboard/postings?limit=1");
    expect(api.ok()).toBeTruthy();

    const role = page.getByLabel("Role", { exact: true });
    await expect(async () => {
      await role.selectOption("Engineering");
      await expect(page).toHaveURL(/family=Engineering/, { timeout: 1000 });
    }).toPass();
    const family = await (await request.get("/api/v1/dashboard/postings?limit=1&role_family=Engineering")).json();
    await expect(total).toContainText(family.page.total.toLocaleString("en-US"));
    await role.selectOption("");
    await expect(page).not.toHaveURL(/family=/);

    const search = page.getByLabel("Describe the job you want");
    await search.fill("zzzz-no-such-role");
    await expect(total).toContainText(/\b0\b/);
    await search.fill("");
  });

  test("the experience slider uses keyboard values, words and the API count", async ({ page, request }) => {
    await page.goto("/postings");
    const slider = page.getByLabel("Your experience", { exact: true });
    await expect(page.locator("label[for]").filter({ hasText: "Your experience" })).toBeVisible();
    await expect(slider).toHaveAttribute("type", "range");
    await expect(slider).toHaveAttribute("aria-valuetext", "Any");
    const cases = [
      { position: 1, value: "0", words: "None", hint: "Jobs that ask for 0 to 1 year. Jobs where 0 years is enough come first." },
      { position: 2, value: "1", words: "1 year", hint: "Jobs that ask for 0 to 1 year." },
      { position: 3, value: "2", words: "2 years", hint: "Jobs that ask for 0 to 2 years." },
      { position: 5, value: "4", words: "4 years", hint: "Jobs that ask for 2 to 4 years." },
      { position: 11, value: "10", words: "10+ years", hint: "Jobs that ask for 8 years or more." },
    ];
    for (const item of cases) {
      await expect(async () => {
        await slider.focus();
        await page.keyboard.press("Home");
        for (let i = 0; i < item.position; i += 1) await page.keyboard.press("ArrowRight");
        await expect(page).toHaveURL(new RegExp(`my_years=${item.value}`), { timeout: 2000 });
      }).toPass();
      await expect(slider).toHaveValue(String(item.position));
      await expect(slider).toHaveAttribute("aria-valuetext", item.words);
      await expect(page.locator(".po-years-value")).toHaveText(item.words);
      const hint = page.getByText(item.hint, { exact: true });
      await expect(hint).toBeVisible();
      const hintId = await page.locator(".po-years-hint").getAttribute("id");
      expect(hintId).toBeTruthy();
      await expect(slider).toHaveAttribute("aria-describedby", hintId!);
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&my_years=${item.value}`)).json();
      await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
    }
    await expect(async () => {
      await slider.focus();
      await page.keyboard.press("Home");
      await expect(page).not.toHaveURL(/my_years=/, { timeout: 2000 });
    }).toPass();
    await expect(slider).toHaveValue("0");
    await expect(slider).toHaveAttribute("aria-valuetext", "Any");
    await expect(page.locator(".po-years-value")).toHaveText("Any");
    await expect(page.locator(".po-years-hint")).toHaveText("");
  });

  test("several quick arrow keys make one Back step for the experience slider", async ({ page }) => {
    await page.goto("/postings");
    const slider = page.getByLabel("Your experience", { exact: true });
    await expect(async () => {
      await slider.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/my_years=4/, { timeout: 2000 });
    }).toPass();
    await expect(slider).toHaveAttribute("aria-valuetext", "4 years");
    await page.goBack();
    await expect(page).toHaveURL(/\/postings$/);
    await expect(slider).toHaveValue("0");
    await expect(slider).toHaveAttribute("aria-valuetext", "Any");
  });

  test("Back and Clear all move the experience slider, and my_years=4 shows 4 years", async ({ page }) => {
    await page.goto("/postings?my_years=4");
    const slider = page.getByLabel("Your experience", { exact: true });
    await expect(slider).toHaveValue("5");
    await expect(slider).toHaveAttribute("aria-valuetext", "4 years");
    await expect(page.locator(".po-years-value")).toHaveText("4 years");
    await expect(page.getByText("Jobs that ask for 2 to 4 years.", { exact: true })).toBeVisible();
    // One press, maybe before the code of the page is ready: it still counts, and only once.
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/my_years=5/, { timeout: 15_000 });
    await expect(page.locator(".po-years-value")).toHaveText("5 years");
    await page.goBack();
    await expect(page).toHaveURL(/my_years=4/);
    await expect(slider).toHaveValue("5");
    await expect(page.locator(".po-years-value")).toHaveText("4 years");
    await expect(async () => {
      await page.getByRole("button", { name: "Clear all" }).click();
      await expect(page).toHaveURL(/\/postings$/, { timeout: 1000 });
    }).toPass();
    await expect(slider).toHaveValue("0");
    await expect(slider).toHaveAttribute("aria-valuetext", "Any");
    await expect(page.locator(".po-years-value")).toHaveText("Any");
    await expect(page.locator(".po-years-hint")).toHaveText("");
  });

  test("rows show the years stated, the country only when not named, and one link each", async ({ page }) => {
    const row = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
      id, title, company: "Acme", domain: "acme.example", stage: "", location: "New York", country: "US", family: "Engineering", pay: "", years: null,
      firstSeenAt: "2026-12-20T00:00:00Z", companySlug: "acme", postedAt: "2026-12-20T00:00:00Z", closedAt: null,
      sourceUrl: "https://acme.example/jobs", sourceName: "Ashby", ...extra,
    });
    await page.route("**/api/v1/dashboard/postings?**", (route) => route.fulfill({ json: {
      data: [
        row("zero", "Zero Years Role", { years: 0, location: "San Francisco, CA", country: "US", stage: "Seed", pay: "$150K–$200K" }),
        row("one", "One Year Role", { years: 1, location: "New York, United States", country: "US" }),
        row("two", "Two Year Role", { years: 2, location: "Remote - US", country: "US", pay: "$150K–$200K" }),
        row("campus", "Campus Role", { years: null, location: "Campus, Boston", country: "US" }),
        row("toronto", "Toronto Role", { years: 3, location: "Toronto, Ontario, Canada", country: "Canada" }),
        row("both", "Both Countries Role", { years: null, location: "Remote", country: "US + Canada" }),
      ],
      understood: null, read: [], no_match: null, unstated: null,
      page: { number: 1, limit: 40, total: 6, next_page: null },
    } }));
    await page.goto("/postings");
    const role = page.getByLabel("Role", { exact: true });
    await expect(async () => {
      await role.selectOption("Engineering");
      await expect(page).toHaveURL(/family=Engineering/, { timeout: 1000 });
      await expect(page.getByText("Zero Years Role")).toBeVisible({ timeout: 1000 });
    }).toPass();
    const rows = page.locator(".po-list .po-row");
    await expect(rows).toHaveCount(6);
    await expect(page.locator(".po-list a[href^='/job/']")).toHaveCount(6);
    await expect(page.locator(".po-list a[href^='http']")).toHaveCount(0);
    const shapes = await rows.evaluateAll((items) => items.map((item) => ({
      tag: item.tagName, links: item.querySelectorAll("a").length,
    })));
    expect(shapes).toEqual(Array.from({ length: 6 }, () => ({ tag: "A", links: 0 })));
    await expect(page.locator("a[href='https://acme.example/jobs']")).toHaveCount(0);
    await expect(page.getByText("Ashby ↗")).toHaveCount(0);

    const zero = page.locator("a[href='/job/zero']");
    const one = page.locator("a[href='/job/one']");
    const two = page.locator("a[href='/job/two']");
    const campus = page.locator("a[href='/job/campus']");
    const toronto = page.locator("a[href='/job/toronto']");
    const both = page.locator("a[href='/job/both']");
    await expect(zero).toContainText("0 years is enough");
    await expect(zero).toContainText("Acme · San Francisco, CA, US · Seed");
    await expect(one).toContainText("1+ years");
    await expect(one).toContainText("Acme · New York, United States");
    await expect(one).not.toContainText("New York, United States, US");
    await expect(two).toContainText("2+ years");
    await expect(two).toContainText("Acme · Remote - US");
    await expect(two).not.toContainText("Remote - US, US");
    await expect(campus).toContainText("Acme · Campus, Boston, US");
    await expect(campus).not.toContainText("years");
    await expect(toronto).toContainText("3+ years");
    await expect(toronto).toContainText("Acme · Toronto, Ontario, Canada");
    await expect(toronto).not.toContainText("Canada, Canada");
    await expect(both).toContainText("Acme · Remote, US + Canada");
    const experience = page.getByLabel("Your experience", { exact: true });
    await expect(async () => {
      await experience.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/my_years=4/, { timeout: 2000 });
    }).toPass();
    await expect(zero).toContainText("0 years is enough");
    await expect(one).toContainText("1+ years");
    await expect(two).toContainText("2+ years");
  });

  test("the country filter matches the API total and writes the country in the row", async ({ page, request }) => {
    await page.goto("/postings");
    await openMore(page);
    const country = page.getByLabel("Country", { exact: true });
    for (const [label, value, mark] of [["Canada", "ca", /Canada|Canadian/i], ["US", "us", /USA?|U\.S\.|United States|\bUS\b/i]] as const) {
      await expect(async () => {
        await country.selectOption(value);
        await expect(page).toHaveURL(new RegExp(`country=${value}`), { timeout: 1000 });
        await expect(country).toHaveValue(value);
      }).toPass();
      await expect(country.locator("option:checked")).toHaveText(label);
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&country=${value}`)).json();
      await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
      if (body.page.total > 0) {
        await expect(page.locator("main a[href^='/job/']").first()).toContainText(mark);
        await expect(page.locator(".a-country")).toHaveCount(0);
      }
    }
  });

  test("the pay slider words, aria text, address and total agree with the API", async ({ page, request }) => {
    await page.goto("/postings");
    const low = page.getByLabel("Lowest pay", { exact: true });
    const high = page.getByLabel("Highest pay", { exact: true });
    const words = page.locator(".po-pay-slider .po-slider-value");
    const hint = page.locator(".po-pay-slider .po-slider-hint");
    await expect(page.getByRole("group", { name: "Pay a year" })).toBeVisible();
    await expect(page.locator(".po-pay-slider").getByText("Pay a year", { exact: true })).toBeVisible();
    await expect(low).toHaveAttribute("type", "range");
    await expect(low).toHaveAttribute("min", "0");
    await expect(low).toHaveAttribute("max", "300");
    await expect(low).toHaveAttribute("step", "10");
    await expect(high).toHaveAttribute("type", "range");
    await expect(high).toHaveAttribute("min", "0");
    await expect(high).toHaveAttribute("max", "300");
    await expect(high).toHaveAttribute("step", "10");
    await expect(low).toHaveValue("0");
    await expect(high).toHaveValue("300");
    await expect(words).toHaveText("Any");
    await expect(low).toHaveAttribute("aria-valuetext", "No lowest pay");
    await expect(high).toHaveAttribute("aria-valuetext", "No highest pay");
    await expect(hint).toHaveText("");

    const expectTotal = async (query: string) => {
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&${query}`)).json();
      await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
    };

    await expect(async () => {
      await low.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 12; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/min_pay=120/, { timeout: 2000 });
    }).toPass();
    await expect(low).toHaveValue("120");
    await expect(low).toHaveAttribute("aria-valuetext", "$120K");
    await expect(high).toHaveAttribute("aria-valuetext", "No highest pay");
    await expect(words).toHaveText("$120K or more");
    const hintId = await hint.getAttribute("id");
    expect(hintId).toBeTruthy();
    await expect(hint).toHaveText("Jobs that state pay in this range.");
    await expect(low).toHaveAttribute("aria-describedby", hintId!);
    await expect(high).toHaveAttribute("aria-describedby", hintId!);
    await expectTotal("min_pay=120");

    await expect(async () => {
      await high.focus();
      await page.keyboard.press("End");
      for (let i = 0; i < 10; i += 1) await page.keyboard.press("ArrowLeft");
      await expect(page).toHaveURL(/min_pay=120&max_pay=200/, { timeout: 2000 });
    }).toPass();
    await expect(high).toHaveValue("200");
    await expect(high).toHaveAttribute("aria-valuetext", "$200K");
    await expect(words).toHaveText("$120K to $200K");
    await expect(hint).toHaveText("Jobs that state pay in this range.");
    await expectTotal("min_pay=120&max_pay=200");

    await expect(async () => {
      await low.focus();
      await page.keyboard.press("End");
      await expect(page).toHaveURL(/min_pay=200&max_pay=200/, { timeout: 2000 });
    }).toPass();
    await expect(low).toHaveValue("200");
    await expect(low).toHaveAttribute("aria-valuetext", "$200K");
    await expect(high).toHaveAttribute("aria-valuetext", "$200K");
    await expect(words).toHaveText("$200K");
    await expectTotal("min_pay=200&max_pay=200");
  });

  test("the pay slider moves by dragging a thumb and by clicking the track", async ({ page }) => {
    await page.goto("/postings");
    const low = page.getByLabel("Lowest pay", { exact: true });
    const words = page.locator(".po-pay-slider .po-slider-value");
    const box = await page.locator(".po-pay-track").boundingBox();
    expect(box).not.toBeNull();
    const y = box!.y + box!.height / 2;
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("Home");
      await page.mouse.move(thumbX(box!, 0), y);
      await page.mouse.down();
      await page.mouse.move(thumbX(box!, 120), y, { steps: 8 });
      await page.mouse.up();
      await expect(page).toHaveURL(/min_pay=120/, { timeout: 5000 });
    }).toPass();
    await expect(low).toHaveValue("120");
    await expect(words).toHaveText("$120K or more");

    const track = page.locator(".po-pay-track");
    await expect(async () => {
      await track.click({ position: { x: thumbX(box!, 60) - box!.x, y: box!.height / 2 } });
      await expect(page).toHaveURL(/min_pay=60/, { timeout: 5000 });
    }).toPass();
    await expect(low).toHaveValue("60");
    await expect(words).toHaveText("$60K or more");
  });

  test("the pay thumbs never cross and stay at 10 or more", async ({ page }) => {
    await page.goto("/postings?min_pay=120&max_pay=200");
    const low = page.getByLabel("Lowest pay", { exact: true });
    const high = page.getByLabel("Highest pay", { exact: true });
    await expect(low).toHaveValue("120");
    await expect(high).toHaveValue("200");
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("End");
      await expect(page).toHaveURL(/min_pay=200&max_pay=200/, { timeout: 2000 });
    }).toPass();
    await expect(low).toHaveValue("200");
    await expect(high).toHaveValue("200");
    await low.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(400);
    await expect(page).toHaveURL(/min_pay=200&max_pay=200/);
    await expect(low).toHaveValue("200");
    await high.focus();
    await page.keyboard.press("Home");
    await page.waitForTimeout(400);
    await expect(page).toHaveURL(/min_pay=200&max_pay=200/);
    await expect(high).toHaveValue("200");

    await page.goto("/postings");
    await expect(async () => {
      await high.focus();
      await page.keyboard.press("Home");
      await expect(page).toHaveURL(/max_pay=10/, { timeout: 2000 });
    }).toPass();
    await expect(high).toHaveValue("10");
    await expect(page.locator(".po-pay-slider .po-slider-value")).toHaveText("Up to $10K");

    await page.goto("/postings");
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("End");
      await expect(page).toHaveURL(/min_pay=300/, { timeout: 2000 });
    }).toPass();
    await expect(low).toHaveValue("300");
    await expect(page).not.toHaveURL(/max_pay=/);
    await expect(page.locator(".po-pay-slider .po-slider-value")).toHaveText("$300K or more");
  });

  test("both thumbs on one spot can be pulled apart, low and high on the track", async ({ page }) => {
    for (const spot of [
      { query: "min_pay=120&max_pay=120", from: 120, to: 200, url: /min_pay=120&max_pay=200/, words: "$120K to $200K" },
      { query: "min_pay=180&max_pay=180", from: 180, to: 100, url: /min_pay=100&max_pay=180/, words: "$100K to $180K" },
    ]) {
      await page.goto(`/postings?${spot.query}`);
      const low = page.getByLabel("Lowest pay", { exact: true });
      const high = page.getByLabel("Highest pay", { exact: true });
      await expect(low).toHaveValue(String(spot.from));
      await expect(high).toHaveValue(String(spot.from));
      const box = await page.locator(".po-pay-track").boundingBox();
      expect(box).not.toBeNull();
      const y = box!.y + box!.height / 2;
      await expect(async () => {
        await page.mouse.move(thumbX(box!, spot.from), y);
        await page.mouse.down();
        await page.mouse.move(thumbX(box!, spot.to), y, { steps: 8 });
        await page.mouse.up();
        await expect(page).toHaveURL(spot.url, { timeout: 5000 });
      }).toPass();
      await expect(low).toHaveValue(String(spot.from === 120 ? 120 : spot.to));
      await expect(high).toHaveValue(String(spot.from === 120 ? spot.to : 180));
      await expect(page.locator(".po-pay-slider .po-slider-value")).toHaveText(spot.words);
    }
  });

  test("one Back step for several quick pay keys, and experience then pay makes two", async ({ page }) => {
    await page.goto("/postings");
    const low = page.getByLabel("Lowest pay", { exact: true });
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/min_pay=50/, { timeout: 2000 });
    }).toPass();
    await expect(low).toHaveValue("50");
    await page.goBack();
    await expect(page).toHaveURL(/\/postings$/);
    await expect(low).toHaveValue("0");
    await expect(page.locator(".po-pay-slider .po-slider-value")).toHaveText("Any");

    const experience = page.getByLabel("Your experience", { exact: true });
    await expect(async () => {
      await experience.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/my_years=2/, { timeout: 2000 });
    }).toPass();
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 2; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/min_pay=20&my_years=2/, { timeout: 2000 });
    }).toPass();
    await page.goBack();
    await expect(page).toHaveURL(/my_years=2/);
    await expect(page).not.toHaveURL(/min_pay=/);
    await expect(low).toHaveValue("0");
    await expect(experience).toHaveValue("3");
    await page.goBack();
    await expect(page).toHaveURL(/\/postings$/);
    await expect(experience).toHaveValue("0");
  });

  test("exact old pay values stay in the address and words until their thumb moves", async ({ page }) => {
    await page.goto("/postings?min_pay=125&max_pay=350");
    const low = page.getByLabel("Lowest pay", { exact: true });
    const high = page.getByLabel("Highest pay", { exact: true });
    const words = page.locator(".po-pay-slider .po-slider-value");
    await expect(words).toHaveText("$125K to $350K");
    await expect(low).toHaveValue("130");
    await expect(high).toHaveValue("300");
    await expect(low).toHaveAttribute("aria-valuetext", "$125K");
    await expect(high).toHaveAttribute("aria-valuetext", "$350K");
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 12; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/min_pay=120&max_pay=350/, { timeout: 2000 });
    }).toPass();
    await expect(words).toHaveText("$120K to $350K");
    await expect(high).toHaveAttribute("aria-valuetext", "$350K");

    await page.goto("/postings?min_pay=125&max_pay=350");
    await expect(async () => {
      await high.focus();
      await page.keyboard.press("Home");
      await expect(page).toHaveURL(/min_pay=125&max_pay=130/, { timeout: 2000 });
    }).toPass();
    await expect(low).toHaveValue("130");
    await expect(high).toHaveValue("130");
    await expect(low).toHaveAttribute("aria-valuetext", "$125K");
    await expect(words).toHaveText("$125K to $130K");
  });

  test("States pay matches the API, and moving a thumb or Clear all removes pay=1", async ({ page, request }) => {
    await page.goto("/postings?pay=1");
    const words = page.locator(".po-pay-slider .po-slider-value");
    const hint = page.locator(".po-pay-slider .po-slider-hint");
    const low = page.getByLabel("Lowest pay", { exact: true });
    const high = page.getByLabel("Highest pay", { exact: true });
    await expect(words).toHaveText("States pay");
    await expect(hint).toHaveText("Jobs that state pay.");
    await expect(low).toHaveAttribute("aria-valuetext", "No lowest pay");
    await expect(high).toHaveAttribute("aria-valuetext", "No highest pay");
    const body = await (await request.get("/api/v1/dashboard/postings?limit=40&pay=1")).json();
    expect(body.data.every((row: { pay: string }) => row.pay !== "")).toBe(true);
    await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/min_pay=10/, { timeout: 2000 });
    }).toPass();
    await expect(page).not.toHaveURL(/[?&]pay=1(?:&|$)/);
    await expect(words).toHaveText("$10K or more");
    await expect(hint).toHaveText("Jobs that state pay in this range.");

    await page.goto("/postings?pay=1");
    await expect(async () => {
      await page.getByRole("button", { name: "Clear all" }).click();
      await expect(page).toHaveURL(/\/postings$/, { timeout: 1000 });
    }).toPass();
    await expect(page).not.toHaveURL(/[?&]pay=1(?:&|$)/);
    await expect(words).toHaveText("Any");
    await expect(hint).toHaveText("");
    await expect(low).toHaveValue("0");
    await expect(high).toHaveValue("300");
  });

  test("closed panel chips show, remove a filter, move focus and hide when the panel opens", async ({ page }) => {
    await page.goto("/postings?stage=early&remote=1&posted=7");
    const chipButtons = page.getByRole("button", { name: /^Remove: / });
    await expect(chipButtons).toHaveCount(3);
    const stageChip = page.getByRole("button", { name: "Remove: Early (Seed and Series A)", exact: true });
    const postedChip = page.getByRole("button", { name: "Remove: Last 7 days", exact: true });
    const remoteChip = page.getByRole("button", { name: "Remove: Remote only", exact: true });
    await expect(stageChip).toHaveText("Early (Seed and Series A) ×");
    await expect(stageChip.locator("[aria-hidden='true']")).toHaveText("×");
    await expect(page.locator("#po-more-filters")).toBeHidden();
    await expect(async () => {
      await stageChip.click();
      await expect(page).toHaveURL(/posted=7/);
      await expect(page).toHaveURL(/remote=1/);
      await expect(page).not.toHaveURL(/stage=early/);
      await expect(postedChip).toBeFocused();
    }).toPass();
    await expect(chipButtons).toHaveCount(2);
    await openMore(page);
    await expect(chipButtons).toHaveCount(0);
    await expect(page.locator("#po-more-filters")).toBeVisible();
    const more = page.getByRole("button", { name: /^More filters/ });
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(chipButtons).toHaveCount(2);
    await expect(async () => {
      await postedChip.click();
      await expect(page).toHaveURL(/remote=1/);
      await expect(page).not.toHaveURL(/posted=7/);
      await expect(remoteChip).toBeFocused();
    }).toPass();
    await expect(chipButtons).toHaveCount(1);
    await expect(async () => {
      await remoteChip.click();
      await expect(page).toHaveURL(/\/postings$/);
      await expect(more).toBeFocused();
    }).toPass();
    await expect(chipButtons).toHaveCount(0);
  });

  test("place, company and date filters agree with the API, and Back undoes them", async ({ page, request }) => {
    const total = page.getByTestId("postings-total");
    const expectTotal = async (query: string) => {
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&${query}`)).json();
      await expect(total).toContainText(body.page.total.toLocaleString("en-US"));
    };
    await page.goto("/postings");
    await openMore(page);
    const company = page.getByRole("combobox", { name: "Company", exact: true });
    await expect(async () => {
      await company.click();
      await expect(company).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
    }).toPass();
    await page.getByRole("listbox", { name: "Company", exact: true }).getByRole("option").first().click();
    await expect(page).toHaveURL(/company=/);
    const slug = new URL(page.url()).searchParams.get("company")!;
    await expectTotal(`company=${slug}`);

    const posted = page.getByLabel("Posted", { exact: true });
    await expect(posted.locator("option").first()).toHaveText("Any");
    await expect(async () => {
      await posted.selectOption("30");
      await expect(page).toHaveURL(/posted=30/, { timeout: 1000 });
    }).toPass();
    await expectTotal(`company=${slug}&posted=30`);
    await page.goBack();
    await expect(page).not.toHaveURL(/posted=30/);
    await expectTotal(`company=${slug}`);
    await expect(posted).toHaveValue("");

    await page.getByRole("button", { name: "Clear all" }).click();
    await expect(page).toHaveURL(/\/postings$/);
    const place = page.getByRole("combobox", { name: "Place", exact: true });
    await place.fill("Toronto");
    await place.press("Enter");
    await page.getByLabel("Posted", { exact: true }).selectOption("30");
    await expect(page).toHaveURL(/location=Toronto&posted=30/);
    await expectTotal("location=Toronto&posted=30");
  });

  test("the stage and pay range choices agree with the API", async ({ page, request }) => {
    await page.goto("/postings");
    await openMore(page);
    const stage = page.getByLabel("Stage", { exact: true });
    await expect(stage.locator("option").first()).toHaveText("Any");
    await expect(async () => {
      await stage.selectOption("early");
      await expect(page).toHaveURL(/stage=early/, { timeout: 1000 });
    }).toPass();
    const stageBody = await (await request.get("/api/v1/dashboard/postings?limit=1&stage=early")).json();
    const total = page.getByTestId("postings-total");
    await expect(total).toContainText(stageBody.page.total.toLocaleString("en-US"));

    const low = page.getByLabel("Lowest pay", { exact: true });
    await expect(async () => {
      await low.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 15; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/stage=early&min_pay=150/, { timeout: 2000 });
    }).toPass();
    await expect(page.locator(".po-pay-slider .po-slider-value")).toHaveText("$150K or more");
    const pay = await (await request.get("/api/v1/dashboard/postings?limit=1&stage=early&min_pay=150")).json();
    await expect(total).toContainText(pay.page.total.toLocaleString("en-US"));
  });

  test("old status and kind addresses show one chip that removes the setting", async ({ page }) => {
    for (const [query, label, name] of [
      ["status=closed", "Closed jobs", "Remove: Closed jobs"],
      ["status=all", "Open and closed", "Remove: Open and closed"],
      ["kind=pitch", "Open applications", "Remove: Open applications"],
    ] as const) {
      await page.goto(`/postings?${query}`);
      const chip = page.getByRole("button", { name, exact: true });
      await expect(chip).toBeVisible();
      await expect(chip).toHaveText(`${label} ×`);
      await expect(chip.locator("[aria-hidden='true']")).toHaveText("×");
      await expect(page.getByLabel("Which jobs")).toHaveCount(0);
      await expect(async () => {
        await chip.click();
        await expect(page).toHaveURL(/\/postings$/, { timeout: 1000 });
        await expect(chip).toHaveCount(0);
      }).toPass();
    }
    await page.goto("/postings?kind=pitch&status=closed");
    await expect(page.getByRole("button", { name: "Remove: Open applications", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove: Closed jobs", exact: true })).toHaveCount(0);
  });

  test("Show them too adds the hidden jobs, and Hide them undoes it", async ({ page }) => {
    const row = (id: string, title: string) => ({
      id, title, company: "Acme", domain: "acme.example", stage: "", location: "New York", country: "US", family: "Engineering", pay: "",
      firstSeenAt: "2026-12-20T00:00:00Z", companySlug: "acme", postedAt: "2026-12-20T00:00:00Z", closedAt: null, sourceUrl: "https://acme.example/jobs", sourceName: "Ashby",
    });
    const hidden = 2;
    await page.route("**/api/v1/dashboard/postings?**", (route) => {
      const url = new URL(route.request().url());
      const unstated = url.searchParams.get("unstated") === "1";
      return route.fulfill({ json: {
        data: [row("a", "Designer"), row("b", "Engineer"), row("c", "Analyst")],
        understood: null, read: [], no_match: null,
        unstated: unstated ? null : hidden,
        page: { number: 1, limit: 40, total: unstated ? 3 + hidden : 3, next_page: null },
      } });
    });
    await page.goto("/postings");
    const slider = page.getByLabel("Your experience", { exact: true });
    const total = page.getByTestId("postings-total");
    const note = page.getByTestId("postings-unstated");
    await expect(async () => {
      await slider.focus();
      await page.keyboard.press("Home");
      for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/my_years=4/, { timeout: 2000 });
      await expect(note).toContainText("2 more jobs fit but do not state experience.", { timeout: 1000 });
    }).toPass();
    await expect(total).toContainText(/\b3\b/);
    const button = note.getByRole("button");
    await expect(button).toHaveText("Show them too");
    await expect(async () => {
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/unstated=1/, { timeout: 1000 });
      await expect(button).toHaveText("Hide them", { timeout: 1000 });
    }).toPass();
    await expect(button).toBeFocused();
    await expect(note).toContainText("Includes jobs that do not state experience.");
    await expect(total).toContainText(/\b5\b/);
    await page.keyboard.press("Enter");
    await expect(page).not.toHaveURL(/unstated=1/);
    await expect(note).toContainText("2 more jobs fit but do not state experience.");
    await expect(button).toBeFocused();
    await expect(total).toContainText(/\b3\b/);
  });

  test("More filters shows its number and starts closed with an address", async ({ page }) => {
    await page.goto("/postings?stage=early&remote=1&my_years=4&min_pay=150");
    const more = page.getByRole("button", { name: /^More filters \(2\)/ });
    await expect(more).toBeVisible();
    await expect(more).toContainText("stage, industry, date");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    const id = await more.getAttribute("aria-controls");
    expect(id).toBeTruthy();
    const panel = page.locator(`#${id}`);
    await expect(panel).toBeHidden();
    await expect(page.getByLabel("Stage", { exact: true })).toBeHidden();
    await expect(async () => {
      await more.click();
      await expect(more).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
    }).toPass();
    await expect(panel).toBeVisible();
    await expect(page.getByLabel("Stage", { exact: true })).toHaveValue("early");
    const work = page.getByLabel("Work place", { exact: true });
    await expect(work.locator("option")).toHaveText(["Any", "Remote only"]);
    await expect(work).toHaveValue("1");
    await expect(page.getByRole("combobox", { name: "Industry", exact: true })).toHaveAttribute("placeholder", "Any");
    await expect(page.getByRole("combobox", { name: "Company", exact: true })).toHaveAttribute("placeholder", "Any");
    await expect(page.getByLabel("Posted", { exact: true }).locator("option:checked")).toHaveText("Any");
    await expect(page.getByLabel("Country", { exact: true }).locator("option:checked")).toHaveText("Any");
    await expect(async () => {
      await work.selectOption("");
      await expect(work).toHaveValue("", { timeout: 1000 });
      await expect(page.getByRole("button", { name: /^More filters \(1\)/ })).toBeVisible();
    }).toPass();
    await expect(page).not.toHaveURL(/remote=1/);
  });

  test("sort offers three choices, and an old sort value stays shown", async ({ page }) => {
    await page.goto("/postings");
    const sort = page.getByLabel("Sort");
    await expect(sort.locator("option")).toHaveText(["Newest first", "Highest pay"]);
    await page.goto("/postings?q=engineer");
    await expect(sort.locator("option")).toHaveText(["Best match", "Newest first", "Highest pay"]);
    await page.goto("/postings?q=engineer&sort=comp_low");
    await expect(sort).toHaveValue("comp_low");
    await expect(sort.locator("option:checked")).toHaveText("Lowest pay");
    await expect(sort.locator("option")).toHaveCount(4);
    await page.goto("/postings?q=engineer&sort=listed_oldest");
    await expect(sort).toHaveValue("listed_oldest");
    await expect(sort.locator("option:checked")).toHaveText("First on OH SHI");
  });

  test("at 320 px the fields, both sliders and More filters fit without sideways scroll", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/postings");
    await expect(page.getByRole("button", { name: /^Filters/ })).toHaveCount(0);
    const more = page.getByRole("button", { name: /^More filters/ });
    await expect(more).toContainText("stage, industry, date");
    const role = page.getByLabel("Role", { exact: true });
    const place = page.getByRole("combobox", { name: "Place", exact: true });
    const low = page.getByLabel("Lowest pay", { exact: true });
    const high = page.getByLabel("Highest pay", { exact: true });
    const experience = page.getByLabel("Your experience", { exact: true });
    for (const control of [role, place, more, low, high, experience]) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(40);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    }
    await expect(page.getByText("Your experience", { exact: true })).toBeVisible();
    await expect(page.getByText("Pay a year", { exact: true })).toBeVisible();
    await expect(page.locator(".po-years-value")).toHaveText("Any");
    await expect(page.locator(".po-pay-slider .po-slider-value")).toHaveText("Any");
    await expectNoHorizontalOverflow(page);

    const boxes = await Promise.all([role, place, page.locator(".po-years"), page.locator(".po-pay-slider"), more].map(async (item) => {
      const box = await item.boundingBox();
      expect(box).not.toBeNull();
      return box!;
    }));
    expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThan(4);
    expect(boxes[0].y).toBeLessThan(boxes[2].y);
    expect(boxes[2].y).toBeLessThan(boxes[3].y);
    expect(boxes[3].y).toBeLessThan(boxes[4].y);

    await openMore(page);
    await expect(page.getByRole("combobox", { name: "Industry", exact: true })).toBeVisible();
    await expect(page.getByLabel("Stage", { exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Company", exact: true })).toBeVisible();
    await expect(page.getByLabel("Posted", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Country", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Work place", { exact: true })).toBeVisible();
    const moreBox = await more.boundingBox();
    const panelBox = await page.locator("#po-more-filters").boundingBox();
    expect(moreBox).not.toBeNull();
    expect(panelBox).not.toBeNull();
    expect(panelBox!.y).toBeGreaterThan(moreBox!.y);
    await expectNoHorizontalOverflow(page);
  });

  test("the controls show what the sentence asks for, and a slider takes over when it moves", async ({ page }) => {
    await page.goto("/postings?q=" + encodeURIComponent("engineer in san francisco over $100K with 4 years of experience"));
    const card = page.locator(".po-filters");
    await expect(card.getByText("From your search", { exact: true })).toHaveCount(2);
    await expect(card.getByText("$100K or more a year.")).toBeVisible();
    await expect(card.getByText("Up to 4 years of experience.")).toBeVisible();
    await expect(page.getByPlaceholder("In San Francisco")).toBeVisible();
    await page.getByLabel("Your experience").focus();
    for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/my_years=3/);
    await expect(card.getByText("Jobs that ask for 1 to 3 years.")).toBeVisible();
    await expect(card.getByText("Up to 4 years of experience.")).toHaveCount(0);
  });

  test("the page says how it read the search words", async ({ page }) => {
    await page.goto("/postings?q=engineer+in+Toronto");
    // The test data can hold no such job; then the page says that instead.
    await expect(page.getByTestId("postings-understood")).toContainText(/engineer jobs, in Toronto|No match in Toronto for: engineer jobs/i);
  });

  test("the check hides jobs that do not fit the sentence, and the reader can show them", async ({ page }) => {
    const row = (id: string, title: string) => ({
      id, title, company: "Acme", domain: "acme.example", stage: "", location: "New York", country: "US", family: "Engineering", pay: "",
      firstSeenAt: "2026-12-20T00:00:00Z", companySlug: "acme", postedAt: "2026-12-20T00:00:00Z", closedAt: null, sourceUrl: "https://acme.example/jobs", sourceName: "Ashby",
    });
    let answer = { checked: true, misfits: ["wrong"] };
    const asked: unknown[] = [];
    await page.route("**/api/v1/dashboard/postings?**", (route) => route.fulfill({ json: {
      data: [row("right", "Data Engineer, Clinics"), row("wrong", "Data Engineer, Trucks")], understood: null, read: [], no_match: null, page: { number: 1, limit: 40, total: 2, next_page: null },
    } }));
    await page.route("**/api/v1/dashboard/postings/check", (route) => { asked.push(route.request().postDataJSON()); return route.fulfill({ json: answer }); });
    await page.goto("/postings");
    const search = page.getByRole("searchbox", { name: "Describe the job you want" });
    const wrong = page.getByText("Data Engineer, Trucks");
    // Retried: words typed before hydration are lost.
    await expect(async () => {
      await search.fill("");
      await search.fill("data engineer in health");
      await expect(wrong).toBeVisible({ timeout: 2000 });
    }).toPass();
    const note = page.getByTestId("postings-check");
    await expect(note).toContainText("1 does not fit and is hidden");
    await expect(wrong).toBeHidden();
    await expect(page.getByText("Data Engineer, Clinics")).toBeVisible();
    expect(asked).toEqual([{ q: "data engineer in health", ids: ["right", "wrong"] }]);
    await note.getByRole("button", { name: "Show them" }).click();
    await expect(wrong).toBeVisible();

    // Nothing fits: the closest jobs stay on the page.
    answer = { checked: true, misfits: ["right", "wrong"] };
    await search.fill("data engineer in space");
    await expect(note).toContainText("found none that fits them all");
    await expect(wrong).toBeVisible();

    // The check is off: the page looks as it did before.
    answer = { checked: false, misfits: [] };
    await search.fill("data engineer in music");
    await expect.poll(() => asked.length).toBe(3);
    await expect(note).toBeHidden();
    await expect(wrong).toBeVisible();

    // Two words are a title, and the rules read those well.
    await search.fill("data engineer");
    await page.waitForTimeout(1500);
    expect(asked).toHaveLength(3);
  });

  test("a posting row opens its job page", async ({ page }) => {
    await page.goto("/postings");
    const row = page.locator("main a[href^='/job/']").first();
    test.skip((await row.count()) === 0, "No open roles in this dataset");
    await row.click();
    await expect(page).toHaveURL(/\/job\//);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: /careers page/i }).first()).toBeVisible();
  });

  test("postings, job and company pages fit small screens", async ({ page }) => {
    await page.goto("/postings");
    await expectNoHorizontalOverflow(page);
    await expectNoSeriousAxeViolations(page);
    const row = page.locator("main a[href^='/job/']").first();
    if ((await row.count()) === 0) return;
    await row.click();
    await expect(page).toHaveURL(/\/job\//);
    await expectNoHorizontalOverflow(page);
    const companyLink = page.locator("main a[href^='/company/']").first();
    if ((await companyLink.count()) === 0) return;
    await companyLink.click();
    await expect(page).toHaveURL(/\/company\//);
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("companies", () => {
  const openCounts = (page: Page) => page.locator(".ct-row .ct-open").evaluateAll((cells) =>
    cells.map((cell) => Number(cell.textContent!.replace(/,/g, ""))));

  test("the table sorts, filters and links to the jobs of a company", async ({ page }, testInfo) => {
    await page.goto("/companies");
    await expect(page.getByRole("heading", { level: 1, name: "Companies" })).toBeVisible();
    await expect(page.getByLabel("Industry")).toBeVisible();
    const counts = await openCounts(page);
    expect(counts.length).toBeGreaterThan(0);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));

    if (!isMobile(testInfo.project.name)) {
      await expect(page.getByRole("columnheader", { name: "Industry" })).toBeVisible();
      const header = page.getByRole("columnheader", { name: "Company" });
      await header.getByRole("link").click();
      await expect(page).toHaveURL(/sort=name/);
      await expect(header).toHaveAttribute("aria-sort", "ascending");
      const names = await page.locator(".ct-name").allTextContents();
      expect(names).toEqual([...names].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)));
    }

    await page.goto("/companies?hiring=1");
    const jobs = page.locator(".ct-open a").first();
    const count = (await jobs.textContent())!;
    await jobs.click();
    await expect(page).toHaveURL(/\/postings\?company=/);
    await expect(page.getByTestId("postings-total")).toContainText(count);
  });

  test("the page is accessible and fits the screen", async ({ page }) => {
    await page.goto("/companies");
    await expectNoHorizontalOverflow(page);
    await expectNoSeriousAxeViolations(page);
  });
});
