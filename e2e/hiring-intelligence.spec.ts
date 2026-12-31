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
    for (const id of ["postings", "companies", "old-jobs"]) {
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

async function openPay(page: Page) {
  const button = page.getByRole("button", { name: /^Pay:/ });
  await expect(async () => {
    if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
  }).toPass();
  const panel = page.getByRole("dialog", { name: "Pay" });
  await expect(panel).toBeVisible();
  return panel;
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

    const search = page.getByLabel("Search postings by role, company or city");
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

  test("the 0 years mark shows only for my_years 0 to 2 on rows that state 0 years", async ({ page }) => {
    const row = (id: string, title: string, years: number | null) => ({
      id, title, company: "Acme", domain: "acme.example", stage: "", location: "New York", country: "US", family: "Engineering", pay: "", years,
      firstSeenAt: "2026-12-20T00:00:00Z", companySlug: "acme", postedAt: "2026-12-20T00:00:00Z", closedAt: null, sourceUrl: "https://acme.example/jobs", sourceName: "Ashby",
    });
    await page.route("**/api/v1/dashboard/postings?**", (route) => route.fulfill({ json: {
      data: [row("zero", "Zero Years Role", 0), row("one", "One Year Role", 1), row("none", "Unstated Years Role", null)],
      understood: null, read: [], no_match: null, unstated: null,
      page: { number: 1, limit: 40, total: 3, next_page: null },
    } }));
    await page.goto("/postings");
    const role = page.getByLabel("Role", { exact: true });
    await expect(async () => {
      await role.selectOption("Engineering");
      await expect(page).toHaveURL(/family=Engineering/, { timeout: 1000 });
      await expect(page.getByText("Zero Years Role")).toBeVisible({ timeout: 1000 });
    }).toPass();
    const zeroRow = page.locator("a[href='/job/zero']");
    const oneRow = page.locator("a[href='/job/one']");
    const noneRow = page.locator("a[href='/job/none']");
    const mark = page.getByText("0 years is enough", { exact: true });
    await expect(mark).toHaveCount(0);
    const slider = page.getByLabel("Your experience", { exact: true });
    const setYears = async (position: number, value: string) => {
      await expect(async () => {
        await slider.focus();
        await page.keyboard.press("Home");
        for (let i = 0; i < position; i += 1) await page.keyboard.press("ArrowRight");
        await expect(page).toHaveURL(new RegExp(`my_years=${value}`), { timeout: 2000 });
      }).toPass();
    };
    await setYears(1, "0");
    await expect(mark).toHaveCount(1);
    await expect(zeroRow).toContainText("0 years is enough");
    await expect(page.getByRole("link", { name: /0 years is enough/ })).toHaveCount(1);
    await expect(oneRow).not.toContainText("0 years is enough");
    await expect(noneRow).not.toContainText("0 years is enough");
    await setYears(3, "2");
    await expect(mark).toHaveCount(1);
    await expect(zeroRow).toContainText("0 years is enough");
    await expect(oneRow).not.toContainText("0 years is enough");
    await expect(noneRow).not.toContainText("0 years is enough");
    await setYears(4, "3");
    await expect(mark).toHaveCount(0);
    await setYears(2, "1");
    await expect(mark).toHaveCount(1);
    await expect(zeroRow).toContainText("0 years is enough");
    await expect(oneRow).not.toContainText("0 years is enough");
    await expect(noneRow).not.toContainText("0 years is enough");
  });

  test("the country filter matches the API total and marks each row", async ({ page, request }) => {
    await page.goto("/postings");
    await openMore(page);
    const country = page.getByLabel("Country", { exact: true });
    for (const [label, value, mark] of [["Canada", "ca", /Canada/], ["US", "us", /US/]] as const) {
      await expect(async () => {
        await country.selectOption(value);
        await expect(page).toHaveURL(new RegExp(`country=${value}`), { timeout: 1000 });
        await expect(country).toHaveValue(value);
      }).toPass();
      await expect(country.locator("option:checked")).toHaveText(label);
      const body = await (await request.get(`/api/v1/dashboard/postings?limit=1&country=${value}`)).json();
      await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
      if (body.page.total > 0) {
        await expect(page.locator("main a[href^='/job/'] .a-country").first()).toHaveText(mark);
      }
    }
  });

  test("the pay filter matches the API total and every row states pay", async ({ page, request }) => {
    await page.goto("/postings?pay=1");
    const pay = page.getByRole("button", { name: /^Pay:/ });
    await expect(pay).toHaveText("States pay");
    const body = await (await request.get("/api/v1/dashboard/postings?limit=40&pay=1")).json();
    expect(body.data.every((row: { pay: string }) => row.pay !== "")).toBe(true);
    await expect(page.getByTestId("postings-total")).toContainText(body.page.total.toLocaleString("en-US"));
    const panel = await openPay(page);
    await expect(panel.getByRole("checkbox")).toHaveCount(0);
    await expect(async () => {
      await panel.getByRole("button", { name: "Any pay", exact: true }).click();
      await expect(page).not.toHaveURL(/pay=1/, { timeout: 1000 });
    }).toPass();
    await expect(panel).toBeHidden();
    await expect(pay).toHaveText("Any pay");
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

    const posted = page.getByLabel("Date posted");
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
    const place = page.getByRole("combobox", { name: "Place" });
    await place.fill("Toronto");
    await place.press("Enter");
    await page.getByLabel("Date posted").selectOption("30");
    await expect(page).toHaveURL(/location=Toronto&posted=30/);
    await expectTotal("location=Toronto&posted=30");
  });

  test("the stage and pay choices agree with the API", async ({ page, request }) => {
    await page.goto("/postings");
    await openMore(page);
    await expect(async () => {
      await page.getByLabel("Company stage").selectOption("early");
      await expect(page).toHaveURL(/stage=early/, { timeout: 1000 });
    }).toPass();
    const stage = await (await request.get("/api/v1/dashboard/postings?limit=1&stage=early")).json();
    await expect(page.getByTestId("postings-total")).toContainText(stage.page.total.toLocaleString("en-US"));

    const panel = await openPay(page);
    await expect(async () => {
      await panel.getByRole("button", { name: "$150K or more", exact: true }).click();
      await expect(page).toHaveURL(/stage=early&min_pay=150/, { timeout: 1000 });
    }).toPass();
    await expect(page.getByRole("button", { name: /^Pay:/ })).toHaveText("$150K or more");
    const pay = await (await request.get("/api/v1/dashboard/postings?limit=1&stage=early&min_pay=150")).json();
    await expect(page.getByTestId("postings-total")).toContainText(pay.page.total.toLocaleString("en-US"));
  });

  test("a typed pay range sets min_pay and max_pay and shows it in the field", async ({ page }) => {
    await page.goto("/postings");
    const panel = await openPay(page);
    await panel.getByLabel("From").fill("120");
    await panel.getByLabel("To").fill("160");
    await panel.getByLabel("To").press("Enter");
    await expect(page).toHaveURL(/min_pay=120/);
    await expect(page).toHaveURL(/max_pay=160/);
    const pay = page.getByRole("button", { name: /^Pay:/ });
    await expect(pay).toHaveText("$120K–$160K");
    await expect(pay).toHaveAccessibleName("Pay: $120K–$160K");
  });

  test("a pay range typed the wrong way round is swapped, and leaving the panel applies it", async ({ page }) => {
    await page.goto("/postings");
    const panel = await openPay(page);
    await panel.getByLabel("From").fill("160");
    await panel.getByLabel("To").fill("120");
    await page.getByRole("heading", { level: 1 }).click();
    await expect(page).toHaveURL(/min_pay=120&max_pay=160/);
    await expect(panel).toBeHidden();
    await expect(page.getByRole("button", { name: /^Pay:/ })).toHaveText("$120K–$160K");
  });

  test("Esc closes the pay panel and returns focus to its field", async ({ page }) => {
    await page.goto("/postings");
    const pay = page.getByRole("button", { name: /^Pay:/ });
    const panel = await openPay(page);
    await panel.getByLabel("From").focus();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(pay).toHaveAttribute("aria-expanded", "false");
    await expect(pay).toBeFocused();
  });

  test("Back undoes a typed pay range in one step and the inputs follow", async ({ page }) => {
    await page.goto("/postings");
    const pay = page.getByRole("button", { name: /^Pay:/ });
    const panel = await openPay(page);
    await panel.getByLabel("From").fill("120");
    await panel.getByLabel("To").fill("160");
    await panel.getByLabel("To").press("Enter");
    await expect(page).toHaveURL(/min_pay=120&max_pay=160/);
    await page.goBack();
    await expect(page).toHaveURL(/\/postings$/);
    await expect(pay).toHaveText("Any pay");
    await expect(panel.getByLabel("From")).toHaveValue("");
    await expect(panel.getByLabel("To")).toHaveValue("");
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
    await expect(page.getByLabel("Company stage")).toBeHidden();
    await expect(async () => {
      await more.click();
      await expect(more).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
    }).toPass();
    await expect(panel).toBeVisible();
    await expect(page.getByLabel("Company stage")).toHaveValue("early");
    const remote = page.getByRole("button", { name: "Remote only" });
    await expect(remote).toHaveAttribute("aria-pressed", "true");
    await expect(async () => {
      await remote.click();
      await expect(remote).toHaveAttribute("aria-pressed", "false", { timeout: 1000 });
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

  test("at 320 px the fields and experience slider fit without sideways scroll", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/postings");
    await expect(page.getByRole("button", { name: /^Filters/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^More filters/ })).toContainText("stage, industry, date");
    await expect(page.getByLabel("Role", { exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Place", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Pay:/ })).toBeVisible();
    const slider = page.getByLabel("Your experience", { exact: true });
    await expect(slider).toBeVisible();
    await expect(page.getByText("Your experience", { exact: true })).toBeVisible();
    await expect(page.locator(".po-years-value")).toHaveText("Any");
    const sliderBox = await slider.boundingBox();
    expect(sliderBox).not.toBeNull();
    expect(sliderBox!.height).toBeGreaterThanOrEqual(40);
    const more = page.getByRole("button", { name: /^More filters/ });
    const moreBox = await more.boundingBox();
    expect(moreBox).not.toBeNull();
    expect(moreBox!.height).toBeLessThanOrEqual(40);
    expect(moreBox!.x).toBeGreaterThanOrEqual(0);
    expect(moreBox!.x + moreBox!.width).toBeLessThanOrEqual(320);
    await expectNoHorizontalOverflow(page);
    await openMore(page);
    await expect(page.getByLabel("Company stage")).toBeVisible();
    await expect(page.getByLabel("Country", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("at 320 and 375 px the open pay panel lies inside the screen", async ({ page }) => {
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/postings");
      const panel = await openPay(page);
      const box = await panel.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await expectNoHorizontalOverflow(page);
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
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
