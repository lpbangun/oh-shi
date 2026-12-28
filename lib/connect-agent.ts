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

export type ConnectApp = { id: string; name: string; steps?: string[]; command?: string; note?: string };

/**
 * Best first: the apps that most people have, then the tools for a terminal.
 * Steps for the web apps come from each company's help pages, December 2026.
 * Claude Code, Hermes and Gemini CLI were connected for real with these commands.
 */
export const CONNECT_APPS: ConnectApp[] = [
  { id: "claude", name: "Claude", steps: ["Open Customize, then Connectors.", "Select “Add custom connector”.", "Paste the link and select Add. If it asks about sign-in, select “No sign-in”."],
    note: "The Free plan allows one custom connector. On Team and Enterprise, an owner adds it." },
  { id: "chatgpt", name: "ChatGPT", steps: ["On the web, open Plugins, select the plus button, then “Add custom MCP server”.", "Paste the link and select “No authentication”.", "Accept the warning, select “Create as a plugin”, then install it."],
    note: "This needs developer mode." },
  { id: "gemini", name: "Gemini", steps: ["On the web, open Settings, then Connected Apps.", "Under “Custom apps”, select “Add a custom app”.", "Paste the link and select Next.", "In a chat, type @ and select OH SHI."],
    note: "Only in the US, for personal accounts of people 18 or older, with History on." },
  { id: "claude-code", name: "Claude Code", command: `claude mcp add --transport http ohshi ${MCP_URL}` },
  { id: "hermes", name: "Hermes", command: `hermes mcp add ohshi --url ${MCP_URL}`,
    note: "Answer n when it asks about authentication, then Y to turn on the tools. Start a new session after that." },
  { id: "codex", name: "Codex", command: `codex mcp add ohshi --url ${MCP_URL}` },
  { id: "gemini-cli", name: "Gemini CLI", command: `gemini mcp add -s user --transport http ohshi ${MCP_URL}` },
  { id: "other", name: "Other apps", steps: ["Find the place where your app adds an MCP server. It can be a settings page or a file such as mcp.json.", "Add a remote (HTTP) server with the name ohshi and the link above. It needs no key and no sign-in.", "No MCP in your app? The line above works with normal web links."] },
];

export const EXAMPLE_QUESTIONS = [
  "Find me the best startup jobs from this week.",
  "I want to help a founder run the company, in New York.",
  "Which startups that raised money recently fit me?",
];
