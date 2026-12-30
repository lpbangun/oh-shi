import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_INSTRUCTION, claudeConnectorLink, CONNECT_APPS, MCP_URL, ONE_CLICK } from "../lib/connect-agent";

test("each one-click link carries the public address in the form that its app reads", () => {
  const link = (id: string) => new URL(ONE_CLICK.find((app) => app.id === id)!.href);
  const claude = link("claude");
  assert.equal(claude.origin + claude.pathname, "https://claude.ai/customize/connectors");
  assert.deepEqual(Object.fromEntries(claude.searchParams), { modal: "add-custom-connector", connectorName: "OH SHI", connectorUrl: MCP_URL });
  assert.equal(new URL(claudeConnectorLink("https://a.example/api/mcp")).searchParams.get("connectorUrl"), "https://a.example/api/mcp");
  assert.equal(link("chatgpt").searchParams.get("q"), AGENT_INSTRUCTION);
  // An app without a filled-in form gets the link on the clipboard.
  assert.equal(ONE_CLICK.find((app) => app.id === "gemini")!.copyFirst, MCP_URL);
  assert.match(link("codex").searchParams.get("prompt")!, new RegExp(`codex mcp add ohshi --url ${MCP_URL}\n`));
  assert.deepEqual(JSON.parse(atob(link("cursor").searchParams.get("config")!)), { url: MCP_URL });
  assert.deepEqual(JSON.parse(decodeURIComponent(link("vscode").search.slice(1))), { name: "ohshi", type: "http", url: MCP_URL });
});

test("the connect page has a way in for each agent in its list", () => {
  for (const app of CONNECT_APPS) {
    assert.ok(app.id === "other" || app.command?.includes(MCP_URL) || ONE_CLICK.some((one) => one.id === app.id), app.id);
    if (app.more?.button) assert.ok(ONE_CLICK.some((one) => one.id === app.more!.button), app.id);
  }
  for (const one of ONE_CLICK) assert.ok(CONNECT_APPS.some((app) => app.id === one.id), one.id);
});
