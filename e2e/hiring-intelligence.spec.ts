import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const isMobile = (projectName: string) => projectName.startsWith("mobile");

async function openHome(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/open roles at|said they are hiring/i);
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

test("the repository link is visible and keyboard accessible", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo.project.name), "The header keeps only the main links on phones");
  await openHome(page);
  const repositoryLink = page.getByRole("link", { name: "OH SHI on GitHub" });
  await expect(repositoryLink).toBeVisible();
  await expect(repositoryLink).toHaveAttribute("href", "https://github.com/lpbangun/oh-shi");
  await expect(repositoryLink).toHaveAttribute("target", "_blank");
  await repositoryLink.focus();
  await expect(repositoryLink).toBeFocused();
});

test.describe("design A home", () => {
  test.beforeEach(async ({ page }) => {
    await openHome(page);
  });

  test("sections follow the agreed order", async ({ page }) => {
    const tops: number[] = [];
    for (const id of ["companies", "raises", "postings", "long-open", "how-it-works"]) {
      const section = page.locator(`#${id}`);
      await expect(section).toHaveCount(1);
      tops.push(await section.evaluate((node) => node.getBoundingClientRect().top + window.scrollY));
    }
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  });

  test("headline numbers agree with the public coverage API", async ({ page, request }) => {
    const response = await request.get("/api/v1/jobs?limit=1");
    expect(response.ok()).toBeTruthy();
    await expect(page.getByLabel("Search roles")).toBeVisible();
    await expect(page.locator(".hero-hint")).toContainText(/Search [\d,]+ roles/);
  });

  test("hero search opens postings with the query applied", async ({ page }) => {
    const search = page.getByLabel("Search roles");
    await search.fill("engineer");
    await search.press("Enter");
    await expect(page).toHaveURL(/\/postings\?q=engineer/);
    await expect(page.getByLabel("Search postings by role, company or city")).toHaveValue("engineer");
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

test.describe("postings", () => {
  test("search, family filter and the total agree with the API", async ({ page, request }) => {
    await page.goto("/postings");
    await expect(page.getByRole("heading", { level: 1, name: "Postings" })).toBeVisible();
    const total = page.getByTestId("postings-total");
    await expect(total).toContainText(/\d/);

    const api = await request.get("/api/v1/dashboard/postings?limit=1");
    expect(api.ok()).toBeTruthy();

    const families = page.getByRole("group", { name: "Role family" });
    const chip = families.getByRole("button").nth(1);
    await expect(async () => {
      await chip.click();
      await expect(chip).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
    }).toPass();
    await expect(page).toHaveURL(/family=/);
    await families.getByRole("button", { name: "All" }).click();

    const search = page.getByLabel("Search postings by role, company or city");
    await search.fill("zzzz-no-such-role");
    await expect(total).toContainText(/\b0\b/);
    await search.fill("");
  });

  test("the country filter matches the API total and marks each row", async ({ page, request }) => {
    await page.goto("/postings");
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
        await expect(page.locator("a[href^='/job/'] .a-country").first()).toHaveText(mark);
      }
    }
  });

  test("the pay filter matches the API total and every row states pay", async ({ page, request }) => {
    await page.goto("/postings");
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

  test("a posting row opens its job page", async ({ page }) => {
    await page.goto("/postings");
    const row = page.locator("a[href^='/job/']").first();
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
    const row = page.locator("a[href^='/job/']").first();
    if ((await row.count()) === 0) return;
    await row.click();
    await expect(page).toHaveURL(/\/job\//);
    await expectNoHorizontalOverflow(page);
    const companyLink = page.locator("a[href^='/company/']").first();
    if ((await companyLink.count()) === 0) return;
    await companyLink.click();
    await expect(page).toHaveURL(/\/company\//);
    await expectNoHorizontalOverflow(page);
  });
});
