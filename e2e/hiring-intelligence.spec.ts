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

/** Phones keep the filters behind one button. */
async function openFilters(page: Page) {
  const toggle = page.getByRole("button", { name: /^Filters/ });
  if (!(await toggle.isVisible())) return;
  // Retried: a click that lands before hydration is a no-op.
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
  }).toPass();
}

test.describe("postings", () => {
  test("search, family filter and the total agree with the API", async ({ page, request }) => {
    await page.goto("/postings");
    await expect(page.getByRole("heading", { level: 1, name: "Open jobs" })).toBeVisible();
    const total = page.getByTestId("postings-total");
    await expect(total).toContainText(/\d/);

    const api = await request.get("/api/v1/dashboard/postings?limit=1");
    expect(api.ok()).toBeTruthy();

    await openFilters(page);
    const families = page.getByRole("group", { name: "Role family" });
    const chip = families.getByRole("button").nth(1);
    await expect(async () => {
      await chip.click();
      await expect(chip).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
    }).toPass();
    await expect(page).toHaveURL(/family=/);
    await families.getByRole("button", { name: "All roles" }).click();

    const search = page.getByLabel("Search postings by role, company or city");
    await search.fill("zzzz-no-such-role");
    await expect(total).toContainText(/\b0\b/);
    await search.fill("");
  });

  test("the country filter matches the API total and marks each row", async ({ page, request }) => {
    await page.goto("/postings");
    await openFilters(page);
    const countries = page.getByRole("group", { name: "Country" });
    for (const [label, value, mark] of [["Canada", "ca", /Canada/], ["US", "us", /US/]] as const) {
      const chip = countries.getByRole("button", { name: label, exact: true });
      await expect(async () => {
        await chip.click();
        await expect(chip).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
      }).toPass();
      await expect(page).toHaveURL(new RegExp(`country=${value}`));
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&country=${value}`)).json();
      await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
      if (body.page.total > 0) {
        await expect(page.locator("main a[href^='/job/'] .a-country").first()).toHaveText(mark);
      }
    }
  });

  test("the pay filter matches the API total and every row states pay", async ({ page, request }) => {
    await page.goto("/postings");
    await openFilters(page);
    const chip = page.getByRole("button", { name: "Shows pay", exact: true });
    await expect(async () => {
      if ((await chip.getAttribute("aria-pressed")) !== "true") await chip.click();
      await expect(chip).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
      await expect(page).toHaveURL(/pay=1/, { timeout: 1000 });
    }).toPass();
    const body = await (await request.get("/api/v1/dashboard/postings?limit=40&pay=1")).json();
    expect(body.data.every((row: { pay: string }) => row.pay !== "")).toBe(true);
    await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
  });

  test("place, company, date and closed filters agree with the API, and Back undoes them", async ({ page, request }) => {
    const total = page.getByTestId("postings-total");
    const expectTotal = async (query: string) => {
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&${query}`)).json();
      await expect(total).toContainText(body.page.total.toLocaleString("en-US"));
    };
    await page.goto("/postings");
    await openFilters(page);
    const company = page.getByRole("combobox", { name: "Company", exact: true });
    await expect(async () => {
      await company.click();
      await expect(company).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
    }).toPass();
    await page.getByRole("listbox", { name: "Company", exact: true }).getByRole("option").first().click();
    await expect(page).toHaveURL(/company=/);
    const slug = new URL(page.url()).searchParams.get("company")!;
    await expectTotal(`company=${slug}`);

    await page.getByLabel("Open or closed").selectOption("closed");
    await expect(page).toHaveURL(/status=closed/);
    await expectTotal(`company=${slug}&status=closed`);
    await page.goBack();
    await expect(page).not.toHaveURL(/status=closed/);
    await expectTotal(`company=${slug}`);
    await expect(page.getByLabel("Open or closed")).toHaveValue("");

    await page.getByRole("button", { name: "Clear all" }).click();
    await expect(page).toHaveURL(/\/postings$/);
    const place = page.getByRole("combobox", { name: "Place" });
    await place.fill("Toronto");
    await place.press("Enter");
    await page.getByLabel("Date posted").selectOption("30");
    await expect(page).toHaveURL(/location=Toronto&posted=30/);
    await expectTotal("location=Toronto&posted=30");
  });

  test("the stage and pay menus agree with the API", async ({ page, request }) => {
    await page.goto("/postings");
    await openFilters(page);
    for (const [label, value, query] of [["Company stage", "early", "stage=early"], ["Pay for one year", "150", "stage=early&min_pay=150"]]) {
      await expect(async () => {
        await page.getByLabel(label).selectOption(value);
        await expect(page).toHaveURL(new RegExp(query), { timeout: 1000 });
      }).toPass();
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&${query}`)).json();
      await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
    }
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
    const search = page.getByRole("searchbox", { name: /Search postings/ });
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
    const counts = await openCounts(page);
    expect(counts.length).toBeGreaterThan(0);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));

    if (!isMobile(testInfo.project.name)) {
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
