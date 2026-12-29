import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const token = process.env.INGEST_TOKEN || "e2e-local-token";
const auth = { Authorization: `Bearer ${token}` };

test("privacy, terms and removal: linked in the footer, fit the screen, no serious accessibility fault", async ({ page }) => {
  await page.goto("/how-it-works");
  for (const name of ["Privacy", "Terms", "Removal"]) await expect(page.locator("footer").getByRole("link", { name })).toHaveAttribute("href", `/${name.toLowerCase()}`);
  for (const path of ["/privacy", "/terms", "/removal"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("main").getByRole("link", { name: "hello@ohshi.work" })).toHaveAttribute("href", "mailto:hello@ohshi.work");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const { violations } = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
  }
});

test("a person asks in private and leaves the home page at once", async ({ page, request }, info) => {
  // New on each run: a removed person never comes back, also not in the local database.
  const run = `${Date.now()}`, mobile = info.project.name.startsWith("mobile");
  const handle = `e2e${mobile ? "m" : "d"}${run.slice(-9)}`, id = `9${mobile ? 1 : 2}${run}`;
  const stored = await request.post("/api/internal/people", { headers: auth, data: { kind: "statements", records: [{
    id, url: `https://x.com/${handle}/status/${id}`, personName: `Gail ${handle}`, personHandle: handle, personTitle: "Founder", companyName: `Gone ${handle}`, companyDomain: null,
    roles: ["Product engineer"], unpostedRoles: [], contact: "dm", postedAt: new Date(Date.now() - 3_600_000).toISOString(),
    boardStatus: "posted", boardUrl: "https://jobs.ashbyhq.com/example", boardRoleCount: 3, boardCheckedAt: new Date().toISOString(), poster: "founder",
  }] } });
  expect(stored.status()).toBe(202);
  const people = async () => JSON.stringify((await (await request.get("/api/internal/people", { headers: auth })).json()).statements);
  expect(await people()).toContain(handle);
  expect(await (await request.get("/")).text()).toContain(handle);

  await page.setExtraHTTPHeaders({ "cf-connecting-ip": run }); // one visitor can ask only a few times a day
  await page.goto("/removal");
  await page.getByLabel("Link or account name").fill(`https://x.com/${handle}/status/${id}`);
  await page.getByRole("button", { name: "Send in private" }).click();
  await expect(page.locator("#answer")).toContainText("We do not show this person any more");
  expect(await people()).not.toContain(handle);
  expect(await (await request.get("/")).text()).not.toContain(handle);

  expect((await request.get("/api/internal/removals")).status()).toBe(401);
  const waiting = await (await request.get("/api/internal/removals?view=count", { headers: auth })).json();
  expect(Object.keys(waiting)).toEqual(["waiting", "many_hidden"]);
});

// A failed run must not leave a card that pushes the cards of the other tests off the page.
test.afterAll(async ({ request }, info) => {
  const mine = info.project.name.startsWith("mobile") ? "e2em" : "e2ed";
  // Refused requests do not count for the limit of a day, so the test can run many times.
  const { requests } = await (await request.get("/api/internal/removals", { headers: auth })).json();
  for (const { id, handle } of requests) {
    if (handle?.startsWith(mine)) await request.post("/api/internal/removals", { headers: auth, data: { id, answer: "refused" } });
  }
  for (const { personHandle } of (await (await request.get("/api/internal/people", { headers: auth })).json()).statements) {
    if (personHandle.startsWith(mine)) await request.post("/api/internal/people", { headers: auth, data: { kind: "delete", handle: personHandle } });
  }
});

test("a request from another site, or with no link, stores nothing", async ({ request }) => {
  const send = (headers: Record<string, string>, form: Record<string, string>) => request.post("/api/removal", { headers, form, maxRedirects: 0 });
  const foreign = await send({ Origin: "https://evil.example" }, { kind: "person", link: "@e2e_foreign" });
  // The local server refuses it before our route does.
  expect(foreign.status() === 403 || foreign.headers().location.includes("result=invalid")).toBe(true);
  expect((await send({}, { kind: "person", link: "" })).headers().location).toContain("result=invalid");
  expect(await (await request.get("/api/internal/removals", { headers: auth })).text()).not.toContain("e2e_foreign");
});
