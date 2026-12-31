import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { AGENT_INSTRUCTION, MCP_URL } from "../lib/connect-agent";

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
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Connect your agent");

  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const main = page.getByRole("main");
  // A computer has a list at the side, a phone has a menu. Retried: a choice that lands before hydration is a no-op.
  const phone = await main.getByRole("combobox", { name: "Your agent" }).isVisible();
  const choose = (name: string) => expect(async () => {
    if (phone) await main.getByRole("combobox", { name: "Your agent" }).selectOption({ label: name });
    else await main.getByRole("navigation", { name: "Your agent" }).getByRole("link", { name, exact: true }).click();
    await expect(main.getByRole("region")).toHaveCount(1, { timeout: 1_000 });
    await expect(main.getByRole("region", { name, exact: true })).toBeVisible({ timeout: 1_000 });
  }).toPass();

  // Only the steps of the chosen agent show. Claude is first.
  await expect(main.getByRole("region", { name: "Claude", exact: true })).toBeVisible();
  await expect(main.getByText(/Your resume stays with your own agent/).filter({ visible: true })).toHaveCount(1);

  await choose("Gemini CLI");
  await main.getByRole("button", { name: "Copy command" }).click();
  await expect.poll(clipboard).toBe(`gemini mcp add -s user --transport http ohshi ${MCP_URL}`);
  await expect(page).toHaveURL(/\/connect#gemini-cli$/);
  // The address opens the same agent again.
  await page.reload();
  await expect(main.getByRole("region", { name: "Gemini CLI" })).toBeVisible();

  // Gemini has no filled-in form, so its button copies the link before it opens the page.
  await choose("Gemini");
  await context.route(/gemini\.google\.com/, (route) => route.fulfill({ body: "Gemini" }));
  const gemini = context.waitForEvent("page");
  await main.getByRole("link", { name: /^Copy link, open Gemini/ }).click();
  await (await gemini).close();
  await expect.poll(clipboard).toBe(MCP_URL);

  // Muse has no link and no command: a person sends it a message.
  await choose("Muse");
  await main.getByRole("button", { name: "Copy message" }).click();
  await expect.poll(clipboard).toContain(MCP_URL);

  await choose("Any other agent");
  await main.getByRole("button", { name: "Copy the line" }).click();
  await expect.poll(clipboard).toBe(AGENT_INSTRUCTION);
  await main.getByText("Your app takes MCP servers?").click();
  await main.getByRole("button", { name: "Copy link" }).click();
  await expect.poll(clipboard).toBe(MCP_URL);

  await expect(page.getByRole("main")).not.toContainText(/tested/i);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
});

test("the home page bar changes to the button or the text of the chosen agent", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const bar = page.getByRole("region", { name: "Use your own agent" });
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  // Claude is first, and its link works before the page is ready.
  await expect(bar.getByRole("link", { name: "Add to Claude" })).toHaveAttribute("href", /^https:\/\/claude\.ai\/customize\/connectors\?.*connectorUrl=https%3A%2F%2Fohshi\.work%2Fapi%2Fmcp$/);
  await expect(bar.getByRole("button", { name: "Muse" })).toBeHidden();
  // Retried: a press that lands before hydration is a no-op.
  await expect(async () => {
    await bar.getByRole("button", { name: "ChatGPT", exact: true }).click();
    await expect(bar.getByRole("link", { name: "Ask in ChatGPT" })).toHaveAttribute("href", /^https:\/\/chatgpt\.com\/\?/, { timeout: 1_000 });
  }).toPass();
  await bar.getByRole("button", { name: "More agents" }).click();
  for (const [name, text] of [["Pi", `pi mcp add ohshi --url ${MCP_URL}`], ["Muse", MCP_URL], ["Grok Bot", MCP_URL]]) {
    await bar.getByRole("button", { name, exact: true }).click();
    await bar.getByRole("button", { name: `Copy for ${name}` }).click();
    await expect(bar.getByRole("status")).toContainText("Copied.");
    expect(await clipboard()).toContain(text);
  }
  await expect(bar.getByRole("link", { name: "All steps" })).toHaveAttribute("href", "/connect#grok-bot");
  // Gemini has no filled-in form, so its button copies the link before it opens the page.
  await bar.getByRole("button", { name: "Gemini", exact: true }).click();
  await context.route(/gemini\.google\.com/, (route) => route.fulfill({ body: "Gemini" }));
  const gemini = context.waitForEvent("page");
  await bar.getByRole("link", { name: "Open Gemini" }).click();
  await (await gemini).close();
  await expect.poll(clipboard).toBe(MCP_URL);
  if (await bar.getByRole("button", { name: "More agents" }).isVisible()) await bar.getByRole("button", { name: "More agents" }).click();
  await bar.getByRole("button", { name: "Any other agent" }).click();
  await bar.getByRole("button", { name: "Copy the line" }).click();
  await expect.poll(clipboard).toBe(AGENT_INSTRUCTION);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  // The new words fade in, and a half-faded text has too little contrast.
  await bar.evaluate((item) => Promise.all(item.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  const { violations } = await new AxeBuilder({ page }).include(".hc").analyze();
  expect(violations).toEqual([]);

  // The line sends the agent to skill.md. An agent that opens only links it has seen must reach jobs from there.
  const skill = await request.get("/skill.md");
  expect(skill.headers()["content-type"]).toContain("text/plain");
  const text = await skill.text();
  expect(text).toContain("/api/mcp");
  const search = text.match(/https?:\/\/\S+\/find\?q=account\+executive/)![0];
  const found = await request.get(search);
  expect(found.status()).toBe(200);
  expect(await found.text()).toMatch(/\/find\?q=account\+executive&location=New\+York/);
  expect((await request.get("/find?wrong=1")).status()).toBe(400);
});
