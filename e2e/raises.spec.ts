import { expect, test } from "@playwright/test";
import { forecastNextRoles } from "../lib/radar/next-roles";

const token = process.env.INGEST_TOKEN || "e2e-local-token";
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

const raise = (overrides: Record<string, unknown>) => ({
  companyName: "Radar Seed Co", companyDomain: "radarseed.example.com", roundType: "seed", roundInferred: false,
  amountUsd: 4_000_000, announcedOn: today, sourceKind: "news", sourceUrl: "https://example.com/feed",
  evidenceUrl: "https://example.com/story", investors: [], industry: "Software", region: "CA", country: "US", confidence: 70,
  ...overrides,
});

async function post(request: import("@playwright/test").APIRequestContext, kind: string, records: unknown[]) {
  return request.post("/api/internal/radar/import", {
    headers: { authorization: `Bearer ${token}` },
    data: { kind, run_key: `e2e-${kind}-${Date.now()}`, records },
  });
}

// The server keeps the first page of /raises for 5 minutes, and a link that another test touches can load it before
// these raises are stored. No other test opens the 90 days, so that page is always read after the import.
const RAISES = "/raises?days=90";

test.describe.configure({ mode: "serial" });

test.describe("raise radar pages", () => {
  test.beforeAll(async ({ request }) => {
    const probe = await post(request, "raises", []);
    test.skip(probe.status() === 503 || probe.status() === 401, "Set INGEST_TOKEN for the dev server to seed radar data.");
    expect((await post(request, "raises", [
      raise({}),
      raise({ companyName: "Late Stage Labs", companyDomain: "latestage.example.com", roundType: "series_c", amountUsd: 90_000_000, announcedOn: daysAgo(3) }),
      raise({ companyName: "Cognition", companyDomain: "cognition.ai", roundType: "series_a", announcedOn: daysAgo(10) }),
      raise({ companyName: "Old Money Inc", companyDomain: "oldmoney.example.com", announcedOn: daysAgo(60) }),
      raise({ companyName: "Hotplate", companyDomain: "hotplate.com", roundType: "seed", roundInferred: true, announcedOn: daysAgo(5), sourceKind: "form_d",
        sourceUrl: "https://www.sec.gov/Archives/edgar/data/1/primary_doc.xml", evidenceUrl: "https://www.sec.gov/Archives/edgar/data/1/primary_doc.xml" }),
    ])).status()).toBe(202);
    expect((await post(request, "trackers", [{
      companyDomain: "cognition.ai", companyName: "Cognition", modelVersion: "e2e",
      expected: { status: "expected", raiseDate: daysAgo(10), roundType: "series_a", window: { start: daysAgo(-5), likely: daysAgo(-12), end: daysAgo(-30) }, basis: "industry+round (n=12)", sampleSize: 12, confidence: "medium" },
      roles: forecastNextRoles([
        { id: "job_ashby_1", title: "Account Executive", publishedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(), closedAt: null },
        { id: "job_ashby_2", title: "Senior Account Executive", publishedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(), closedAt: null },
      ], "Artificial Intelligence", new Date()),
      ghost: { score: 42, label: "mixed", openJobs: 4, receipts: [{ metric: "open_over_90_days", value: "2/4", detail: "Open roles first seen more than 90 days ago.", examples: ["https://example.com/job/1"] }] },
    }])).status()).toBe(202);
  });

  test("lists recent raises with filters and links tracked companies", async ({ page }) => {
    const list = page.getByLabel("Recent raises");
    await page.goto(RAISES);
    await expect(page.getByRole("heading", { name: /Who raised/ })).toBeVisible();
    await expect(list.getByRole("link", { name: /Cognition/ })).toHaveAttribute("href", "/company/cognition");
    await expect(list.getByRole("row", { name: "Radar Seed Co" })).toBeVisible();
    await expect(list.getByRole("row", { name: /Cognition/ })).toContainText(/open jobs?|Raised/);

    await page.getByRole("slider", { name: "Earliest round" }).focus();
    for (let step = 0; step < 3; step += 1) await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/round_from=series_b/);
    await expect(page).not.toHaveURL(/round_to|stage=/);
    await expect(page.getByRole("group", { name: "Round", exact: true }).locator(".po-slider-value")).toHaveText("Series B or later");
    await expect(list.getByRole("row", { name: "Late Stage Labs" })).toBeVisible();
    await expect(list.getByRole("row", { name: "Radar Seed Co" })).toHaveCount(0);

    await page.goto("/raises?q=old+money");
    await expect(page.getByText("No raises match these filters yet.")).toBeVisible();
    await page.goto("/raises?days=90&q=old+money");
    await expect(list.getByRole("row", { name: "Old Money Inc" })).toBeVisible();
  });

  test("the round slider picks one round, and old links still work", async ({ page }) => {
    const list = page.getByLabel("Recent raises");
    const earliest = page.getByRole("slider", { name: "Earliest round" });
    const latest = page.getByRole("slider", { name: "Latest round" });
    const round = page.getByRole("group", { name: "Round", exact: true });
    const words = round.locator(".po-slider-value");

    await page.goto(`${RAISES}&round_from=series_b`);
    await expect(earliest).toHaveValue("3");
    await expect(latest).toHaveValue("5");

    await latest.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(/round_from=series_b/);
    await expect(page).toHaveURL(/round_to=series_b/);
    await expect(words).toHaveText("Series B only");
    await expect(list.getByRole("row", { name: "Late Stage Labs" })).toHaveCount(0);

    const before = page.url();
    await latest.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(latest).toHaveValue("3");
    await expect(earliest).toHaveValue("3");
    await expect(words).toHaveText("Series B only");
    await expect(page).toHaveURL(before);

    await page.goto(`${RAISES}&stage=late`);
    await expect(list.getByRole("row", { name: "Late Stage Labs" })).toBeVisible();
    await expect(list.getByRole("row", { name: "Radar Seed Co" })).toHaveCount(0);
    await expect(earliest).toHaveValue("3");

    await page.goto(`${RAISES}&round_to=seed`);
    await expect(words).toHaveText("Up to Seed");
    await expect(list.getByRole("row", { name: /Hotplate/ })).toBeVisible();
    await page.getByRole("link", { name: "Named rounds only" }).click();
    await expect(page).toHaveURL(/named=1/);
    await expect(list.getByRole("row", { name: /Hotplate/ })).toHaveCount(0);
    await expect(list.getByRole("row", { name: "Radar Seed Co" })).toBeVisible();

    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(fits).toBe(true);
    const box = await round.boundingBox();
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewportWidth);
  });

  test("the API and MCP filter raises by round", async ({ page }) => {
    const api = await (await page.request.get("/api/v1/raises?days=90&round_from=series_c")).json();
    expect(api.data.round_filter).toBe("Series C or later");
    expect(api.data.raises.length).toBeGreaterThan(0);
    expect(api.data.raises.every((row: { round_type: string }) =>
      ["series_c", "series_d_plus", "growth", "ipo"].includes(row.round_type))).toBe(true);
    expect(api.data.raises.some((row: { company_name: string }) => row.company_name === "Late Stage Labs")).toBe(true);

    const named = await (await page.request.get("/api/v1/raises?days=90&named=1")).json();
    expect(named.data.raises.length).toBeGreaterThan(0);
    expect(named.data.raises.every((row: { round_inferred: boolean }) => row.round_inferred === false)).toBe(true);
    expect(named.data.raises.some((row: { company_name: string }) => row.company_name === "Hotplate")).toBe(false);

    const mcp = await page.request.post("/api/mcp", {
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_raises", arguments: { days: 90, round_from: "series_c" } } },
    });
    const mcpRaises = JSON.parse((await mcp.json()).result.content[0].text);
    expect(mcpRaises.length).toBeGreaterThan(0);
    expect(mcpRaises.every((row: { round: string }) =>
      ["series_c", "series_d_plus", "growth", "ipo"].includes(row.round))).toBe(true);
    expect(mcpRaises.some((row: { company: string; round: string }) => row.company === "Late Stage Labs" && row.round === "series_c")).toBe(true);
  });

  test("shows the likely roles, and the filter gives only quiet raises", async ({ page }) => {
    const list = page.getByLabel("Recent raises");
    await page.goto(RAISES);
    await expect(list.getByRole("row", { name: /Cognition/ })).toContainText(/Likely in 30 days.*Sales/);
    await expect(list.getByRole("row", { name: "Radar Seed Co" })).toContainText("Common after a Seed raise");
    await page.getByRole("link", { name: "Quiet raises" }).click();
    await expect(page).toHaveURL(/quiet=1/);
    await expect(page.getByText("A story can still exist.")).toBeVisible();
    await expect(list.getByRole("row", { name: "Radar Seed Co" })).toHaveCount(0);
    await expect(list.getByRole("row", { name: /Hotplate/ })).toContainText("Quiet raise");
    const api = await (await page.request.get("/api/v1/raises?quiet=1")).json();
    expect(api.data.raises.every((row: { quiet: boolean; source_kind: string }) => row.quiet && row.source_kind === "form_d")).toBe(true);
  });

  test("company page shows hiring outlook with receipts", async ({ page }) => {
    await page.goto("/company/cognition");
    const outlook = page.getByRole("region", { name: "Hiring outlook" });
    await expect(outlook).toBeVisible();
    await expect(outlook).toContainText("Posting health");
    await expect(outlook).toContainText("Usual after a Series A raise");
    await expect(outlook).toContainText("Open more than 90 days");
    await expect(outlook.getByRole("heading", { name: "Most probable next types of role" })).toBeVisible();
    await expect(outlook.locator(".nr-row")).toHaveCount(3);
    await expect(outlook.locator(".nr-row").first()).toContainText("Sales");
    await expect(outlook.locator(".nr-early")).toContainText("weak evidence");
    const mcp = await page.request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_trackers", arguments: { company: "cognition.ai" } } } });
    const tracker = JSON.parse((await mcp.json()).result.content[0].text);
    expect(tracker.next_roles.roles).toHaveLength(3);
    expect(tracker.predicted_roles).toBeUndefined();
    await expect(outlook).not.toContainText(/ghost/i);
  });
});
