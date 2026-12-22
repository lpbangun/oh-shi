/**
 * A remote MCP server (Streamable HTTP transport, stateless, JSON responses)
 * so any agent can query OH SHI directly. Read-only tools; no auth needed
 * because every tool returns the same public data as /api/v1.
 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

type JsonSchema = Record<string, unknown>;
export type McpTool = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  run: (args: Record<string, unknown>) => Promise<unknown>;
};

const str = (description: string) => ({ type: "string", description });
const int = (description: string, maximum = 100) => ({ type: "integer", minimum: 1, maximum, description });

export type McpHandlers = {
  searchJobs(params: URLSearchParams): Promise<unknown>;
  getCompany(key: string): Promise<unknown>;
  listRaises(days: number, limit: number): Promise<unknown>;
  listChanges(params: URLSearchParams): Promise<unknown>;
  getTrackers(input: { company?: string; view: "expected" | "ghost"; limit: number }): Promise<unknown>;
  listXSignals(input: { company?: string; limit: number }): Promise<unknown>;
  /** Optional: data freshness and pipeline health (added with step 2). */
  getCoverage?(): Promise<unknown>;
  listBoards?(input: { company?: string }): Promise<unknown>;
  getPipelineHealth?(): Promise<unknown>;
};

function clampInt(value: unknown, fallback: number, max: number) {
  const parsed = Math.trunc(Number(value));
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(max, parsed) : fallback;
}

export function radarTools(handlers: McpHandlers): McpTool[] {
  return [
    {
      name: "search_jobs",
      description: "Search verified startup job openings in the US and Canada. Supports natural-language q, e.g. 'remote founding engineer at seed fintech'.",
      inputSchema: { type: "object", properties: {
        q: str("Free-text or natural-language query"), company: str("Company slug"), role_family: str("Role family"),
        location: str("Location text"), country: str("us | ca | not_stated"), remote_status: str("remote | hybrid | onsite"), has_pay: str("true = only jobs whose posting states pay"), new_since: str("ISO date: only jobs first seen after it"),
        limit: int("Results, default 20", 100),
      } },
      run: (args) => {
        const params = new URLSearchParams();
        for (const key of ["q", "company", "role_family", "location", "country", "remote_status", "has_pay", "new_since"]) {
          if (typeof args[key] === "string" && args[key]) params.set(key, args[key] as string);
        }
        params.set("limit", String(clampInt(args.limit, 20, 100)));
        return handlers.searchJobs(params);
      },
    },
    {
      name: "get_company",
      description: "One company with its open jobs, latest raise, Expected-hiring window, predicted roles and ghost-posting metrics.",
      inputSchema: { type: "object", required: ["company"], properties: { company: str("Company slug, id or domain") } },
      run: (args) => handlers.getCompany(String(args.company || "")),
    },
    {
      name: "list_raises",
      description: "US and Canada startup raises from SEC Form D, news and X, newest first.",
      inputSchema: { type: "object", properties: { days: int("Lookback in days, default 30", 365), limit: int("Results, default 50") } },
      run: (args) => handlers.listRaises(clampInt(args.days, 30, 365), clampInt(args.limit, 50, 100)),
    },
    {
      name: "list_changes",
      description: "Job change events (opened, changed, closed) after a checkpoint, oldest first.",
      inputSchema: { type: "object", properties: { after: str("ISO timestamp checkpoint"), limit: int("Events, default 100", 500) } },
      run: (args) => {
        const params = new URLSearchParams();
        if (typeof args.after === "string" && args.after) params.set("after", args.after);
        params.set("limit", String(clampInt(args.limit, 100, 500)));
        return handlers.listChanges(params);
      },
    },
    {
      name: "get_trackers",
      description: "Hiring trackers. view=expected lists companies likely to start posting soon; view=ghost lists the most stale-looking job boards with receipts. Pass company for one company.",
      inputSchema: { type: "object", properties: { company: str("Company domain"), view: { type: "string", enum: ["expected", "ghost"] }, limit: int("Results, default 25") } },
      run: (args) => handlers.getTrackers({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
        view: args.view === "ghost" ? "ghost" : "expected",
        limit: clampInt(args.limit, 25, 100),
      }),
    },
    {
      name: "list_x_signals",
      description: "Recent X posts classified as hiring or raise announcements by startups or founders. Signals, not verified openings.",
      inputSchema: { type: "object", properties: { company: str("Company domain"), limit: int("Results, default 25") } },
      run: (args) => handlers.listXSignals({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
        limit: clampInt(args.limit, 25, 100),
      }),
    },
    ...(handlers.getCoverage ? [{
      name: "get_coverage",
      description: "How much OH SHI covers and how fresh it is: verified open jobs, active companies, last refresh time, discovery funnel and current source failures.",
      inputSchema: { type: "object", properties: {} },
      run: () => handlers.getCoverage!(),
    }] : []),
    ...(handlers.listBoards ? [{
      name: "list_boards",
      description: "Job boards OH SHI checks, with last and next check time, check tier, failures and each company's board status (board_active, board_failing, board_quarantined, board_pending, no_board). Pass company (id) to narrow.",
      inputSchema: { type: "object", properties: { company: str("Company id") } },
      run: (args: Record<string, unknown>) => handlers.listBoards!({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
      }),
    }] : []),
    ...(handlers.getPipelineHealth ? [{
      name: "get_pipeline_health",
      description: "Last refresh run (status and alarms), canary boards and the rules for check cadence and job closure (a job closes after 2 clean misses). Use it to judge whether data is trustworthy right now.",
      inputSchema: { type: "object", properties: {} },
      run: () => handlers.getPipelineHealth!(),
    }] : []),
  ];
}

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const rpcError = (id: RpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export async function handleMcpMessage(message: RpcRequest, tools: McpTool[]) {
  const id = message.id;
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") return rpcError(id, -32600, "Invalid Request");
  if (id === undefined) return null; // notification: no response body
  switch (message.method) {
    case "initialize":
      return { jsonrpc: "2.0", id, result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "ohshi", title: "OH SHI startup hiring intelligence", version: "1.0.0" },
        instructions: "Read-only. Verified jobs come from employers' own boards; X and LinkedIn items are signals. Expected windows and ghost scores are estimates with their basis included. Jobs carry a market label (us, remote_us, canada, remote_canada, us_and_canada, remote, other). Check get_pipeline_health before relying on freshness.",
      } };
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } };
    case "tools/call": {
      const name = String(message.params?.name || "");
      const tool = tools.find((item) => item.name === name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`);
      try {
        const value = await tool.run((message.params?.arguments as Record<string, unknown>) || {});
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: { result: value }, isError: false } };
      } catch (error) {
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: error instanceof Error ? error.message : "Tool failed" }], isError: true } };
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${message.method}`);
  }
}

/** HTTP wrapper: POST one message or a batch; GET is not offered (no server stream). */
export async function handleMcpHttp(request: Request, tools: McpTool[]) {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  if (request.method === "GET") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error"), { status: 400, headers });
  }
  const messages = Array.isArray(body) ? body : [body];
  const replies = (await Promise.all(messages.map((message) => handleMcpMessage(message as RpcRequest, tools)))).filter(Boolean);
  if (!replies.length) return new Response(null, { status: 202, headers });
  return new Response(JSON.stringify(Array.isArray(body) ? replies : replies[0]), { status: 200, headers });
}
