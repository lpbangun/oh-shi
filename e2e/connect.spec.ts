import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { AGENT_INSTRUCTION, MCP_URL, SHORT_INSTRUCTION } from "../lib/connect-agent";

test("a person can copy the instruction, the link and a command for their agent", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  // Phones keep the link in a menu. Before the styles load, both forms show, so wait until one is left.
  const link = page.getByRole("banner").getByRole("link", { name: "Connect your agent" }).filter({ visible: true });
  const menu = page.getByRole("banner").locator("summary").filter({ visible: true });
  await expect(link.or(menu)).toHaveCount(1);
  if (await menu.count()) await menu.click();
  await link.click();
  await expect(page).toHaveURL(/\/connect$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Connect your agent to OH SHI");

  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  // Retried: a click that lands before hydration is a no-op.
  await expect(async () => {
    await page.getByRole("button", { name: /^(Copy|Copied)$/ }).first().click();
    expect(await clipboard()).toBe(AGENT_INSTRUCTION);
  }).toPass();
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect.poll(clipboard).toBe(MCP_URL);

  await page.getByRole("tab", { name: "Claude", exact: true }).press("End");
  await expect(page.getByRole("tab", { name: "Other apps" })).toBeFocused();
  await expect(page.getByText(/Your resume stays with your own agent/)).toBeVisible();
  await page.getByRole("tab", { name: "Gemini CLI" }).click();
  await expect(page.getByRole("tabpanel")).toHaveCount(1);
  await page.getByRole("button", { name: "Copy command" }).click();
  await expect.poll(clipboard).toContain(`gemini mcp add -s user --transport http ohshi ${MCP_URL}`);

  await expect(page.getByRole("main")).not.toContainText(/tested/i);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
});

test("the home page has a short instruction to copy", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await expect(async () => {
    await page.getByRole("main").getByRole("button", { name: /^(Copy the line|Copied\. Now paste it)$/ }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(SHORT_INSTRUCTION);
  }).toPass();
  await expect(page.getByRole("button", { name: "Copied. Now paste it" })).toBeVisible();
  // The short text sends the agent to llms.txt, so that file must name the MCP endpoint.
  expect(await (await request.get("/llms.txt")).text()).toContain("/api/mcp");
  await page.getByRole("link", { name: "Steps for each app" }).click();
  await expect(page).toHaveURL(/\/connect$/);
});
