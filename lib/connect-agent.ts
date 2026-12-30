/** Public address of the live site. Change it here when the site moves; every full link follows. */
export const SITE_URL = "https://ohshi.work";
export const MCP_URL = `${SITE_URL}/api/mcp`;

/**
 * The address for full links in a page or an answer. The site also answers on
 * workers.dev, and Cloudflare stores one copy for both addresses, so a link must
 * not follow the address that the visitor used. A local server keeps its own.
 */
export function siteOrigin(requestUrl: string) {
  const { hostname, origin } = new URL(requestUrl);
  return hostname === "localhost" || hostname === "127.0.0.1" ? origin : SITE_URL;
}

/** The one line that a person pastes into their own agent. /skill.md holds the rest (lib/agent-pages.ts). */
export const AGENT_INSTRUCTION = `Read ${SITE_URL}/skill.md and find me startup jobs that fit me.`;

/** For the person, next to the instruction. */
export const PRIVACY_NOTE = "Your resume stays with your own agent. OH SHI gets only the search, such as “sales jobs in New York”.";

const NAME = "OH SHI";

/** Opens Claude's own "Add custom connector" form, filled in. https://claude.com/docs/connectors/building/directory-vs-custom */
export function claudeConnectorLink(mcpUrl = MCP_URL) {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(NAME)}&connectorUrl=${encodeURIComponent(mcpUrl)}`;
}

const CODEX_REQUEST = `Add the MCP server ohshi to Codex with this command: codex mcp add ohshi --url ${MCP_URL}
Then tell me to restart, and to ask you for startup jobs that fit me.`;

export type OneClick = { id: string; name: string; action: string; href: string; what: string; copyFirst?: string };

/**
 * One click for each app, as far as the app allows it (checked 30 December 2026).
 * Claude opens a filled-in form. ChatGPT opens such a form only for servers in its own
 * directory, so it gets a chat. Gemini and Grok have no such form, so they get a copied link.
 * Grok: https://docs.grok.com/grok/connectors
 * Sources for ChatGPT: https://developers.openai.com/api/docs/guides/custom-mcp-server and https://learn.chatgpt.com/docs/extend/mcp.md. A new form or link of an
 * app goes here; the steps by hand are in CONNECT_APPS.
 */
export const ONE_CLICK: OneClick[] = [
  { id: "claude", name: "Claude", action: "Add to Claude", href: claudeConnectorLink(),
    what: "Claude opens its form with everything filled in. Select Add." },
  { id: "chatgpt", name: "ChatGPT", action: "Ask in ChatGPT", href: `https://chatgpt.com/?hints=search&q=${encodeURIComponent(AGENT_INSTRUCTION)}`,
    what: "A chat opens with the request in it. There is nothing to install." },
  { id: "gemini", name: "Gemini", action: "Copy link, open Gemini", href: "https://gemini.google.com/apps", copyFirst: MCP_URL,
    what: "Paste the link under “Custom apps”. Only on a computer, in the US." },
  { id: "codex", name: "Codex", action: "Open in ChatGPT desktop (Codex)", href: `codex://new?prompt=${encodeURIComponent(CODEX_REQUEST)}`,
    what: "The desktop app opens with a request in it. Send it, and Codex adds OH SHI for you." },
  { id: "grok", name: "Grok", action: "Copy link, open Grok", href: "https://grok.com/connectors", copyFirst: MCP_URL,
    what: "Select New Connector, then Custom, and paste the link." },
];

/** `command` is for a terminal. `message` is for an agent that adds a server when you ask it in a chat. `more` is the second way, closed at first: steps that always need the link, and a one-click button if there is one. */
export type ConnectApp = {
  id: string; name: string; group: "app" | "tool" | "other"; command?: string; message?: string; note?: string;
  more?: { title: string; steps: string[]; note?: string; button?: string };
};

const BY_HAND = "The button does not work? Add it by hand";

/**
 * The connect page shows one of these at a time: the button from ONE_CLICK, the command or the message.
 * Steps for the web apps come from each company's help pages, December 2026.
 * Claude Code, Hermes, OpenCode, Pi and Gemini CLI were connected for real with these commands.
 * Grok Bot (https://docs.grok.com/grok-bot) and Muse (https://www.meta.com/help/artificial-intelligence/1687253048996149/)
 * have no link that fills in a form for a server outside their own list. Both take the server as a message.
 */
export const CONNECT_APPS: ConnectApp[] = [
  { id: "claude", name: "Claude", group: "app",
    more: { title: BY_HAND, steps: ["Open Customize, then Connectors.", "Select “Add custom connector”.", "Paste the link and select Add. If it asks about sign-in, select “No sign-in”."],
      note: "The Free plan allows one custom connector. On Team and Enterprise, an owner adds it." } },
  { id: "chatgpt", name: "ChatGPT", group: "app",
    more: { title: "Keep OH SHI in ChatGPT", steps: ["On the web, open chatgpt.com/plugins, select the plus button, then “Add custom MCP server”.", "Name it OH SHI, paste the link and select “No authentication”.", "Select “I understand and want to continue”, then “Create as a plugin”, and install it.", "In a chat, type @ and select OH SHI."],
      note: "No plus button? Your plan or workspace may not allow it." } },
  { id: "gemini", name: "Gemini", group: "app",
    more: { title: BY_HAND, steps: ["On the web, open Settings, then Connected Apps.", "Under “Custom apps”, select “Add a custom app”.", "Paste the link and select Next.", "In a chat, type @ and select OH SHI."],
      note: "Only in the US, for personal accounts of people 18 or older, with History on." } },
  { id: "grok", name: "Grok", group: "app" },
  { id: "grok-bot", name: "Grok Bot", group: "app",
    message: `Add a custom MCP server called ohshi at ${MCP_URL}. It needs no key and no sign-in.`,
    note: "Grok Bot shows the name and the link and asks you to confirm." },
  { id: "muse", name: "Muse", group: "app",
    message: `Create a custom connector for a remote MCP server. Name: OH SHI. URL: ${MCP_URL}. Transport: streamable HTTP. It needs no key and no sign-in.`,
    note: "Send it in the Muse app. Muse asks you some questions and sets it up. Meta does not review custom connectors." },
  { id: "claude-code", name: "Claude Code", group: "tool", command: `claude mcp add --transport http ohshi ${MCP_URL}` },
  { id: "codex", name: "Codex", group: "tool", command: `codex mcp add ohshi --url ${MCP_URL}`,
    more: { title: "Use the ChatGPT desktop app instead", button: "codex", steps: ["Open Settings, then MCP servers, and add a server.", "Name it ohshi, select “Streamable HTTP” and paste the link. Leave the other fields empty.", "Save, then restart the app."],
      note: "This adds OH SHI to Codex, which is part of the desktop app. ChatGPT on the web needs its own setup." } },
  { id: "opencode", name: "OpenCode", group: "tool", command: `opencode mcp add ohshi --url ${MCP_URL}` },
  { id: "pi", name: "Pi", group: "tool", command: `pi mcp add ohshi --url ${MCP_URL}` },
  { id: "hermes", name: "Hermes", group: "tool", command: `hermes mcp add ohshi --url ${MCP_URL}`,
    note: "Answer n when it asks about authentication, then Y to turn on the tools. Start a new session after that." },
  { id: "gemini-cli", name: "Gemini CLI", group: "tool", command: `gemini mcp add -s user --transport http ohshi ${MCP_URL}` },
  { id: "other", name: "Any other agent", group: "other",
    more: { title: "Your app takes MCP servers? Add OH SHI for good", steps: ["Find the place where your app adds an MCP server. It can be a settings page or a file such as mcp.json.", "Add a remote (HTTP) server with the name ohshi and the link above. It needs no key and no sign-in."] } },
];

export const EXAMPLE_QUESTIONS = [
  "Find me the best startup jobs from this week.",
  "I want to help a founder run the company, in New York.",
  "Which startups that raised money recently fit me?",
];
