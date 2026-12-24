/** Public address of the live site. Change it here when the site moves; the whole connect page follows. */
export const SITE_URL = "https://ohshi.lpbangun.workers.dev";
export const MCP_URL = `${SITE_URL}/api/mcp`;

/** The text a person pastes into their own agent. */
export const AGENT_INSTRUCTION = `Connect to OH SHI, a free public list of startup jobs in the US and Canada. It is read-only and needs no account.
MCP server: ${MCP_URL}
If you can add MCP servers, add this one. If you cannot, read ${SITE_URL}/llms.txt and use the web links in it.
Then find startup jobs that fit me. Use what you know about me, and ask me about the work I want if you do not know it. Keep my resume and my personal details with you: send OH SHI only job titles, places and rules. Give me the link to each job and say why it fits. If nothing fits, say so first, then show the closest jobs.`;

/** For the person, next to the instruction. */
export const PRIVACY_NOTE = "Your resume stays with your own agent. OH SHI gets only the search, such as “sales jobs in New York”.";

/** The one-sentence version for the home page. llms.txt holds the MCP address and the web links. */
export const SHORT_INSTRUCTION = `Connect to OH SHI with ${SITE_URL}/llms.txt and find startup jobs that fit me.`;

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
  { id: "other", name: "Other apps", steps: ["Find the place where your app adds an MCP server. It can be a settings page or a file such as mcp.json.", "Add a remote (HTTP) server with the name ohshi and the link above. It needs no key and no sign-in.", "No MCP in your app? Paste the instruction above. Your agent can then read OH SHI with normal web links."] },
];

export const EXAMPLE_QUESTIONS = [
  "Find me the best startup jobs from this week.",
  "I want to help a founder run the company, in New York.",
  "Which startups that raised money recently fit me?",
];
