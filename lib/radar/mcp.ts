import { describeRequirements } from "../job-requirements";
import { listingDates, type ListingDates } from "../listing-dates";
import { PAUSE_TEXT } from "../daily-stop";
import { BUSY_TEXT } from "../request-limits";
import { isDatabaseBusy } from "../watched-db";

/**
 * A remote MCP server (Streamable HTTP transport, stateless, JSON responses)
 * so any agent can query OH SHI directly. Read-only tools; no auth needed
 * because every tool returns the same public data as /api/v1.
 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

type JsonSchema = Record<string, unknown>;
export type McpTool = {
  name: string;
  /** What the person reads when their app asks to allow the tool. */
  title: string;
  description: string;
  inputSchema: JsonSchema;
  run: (args: Record<string, unknown>) => Promise<unknown>;
};

type SearchedJob = {
  id: string; title: string; location: string; remoteStatus: string; compensation: string; canonicalUrl: string;
  employmentType?: string | null; firstSeenAt: string; publishedAt?: string | null; sourceUpdatedAt?: string | null;
  visaSponsorship?: string | null; workEligibility?: string | null; minYearsExperience?: number | null;
  company?: { name: string; domain: string; stage: string; latestFundingLabel?: string | null; latestFundingDate?: string | null };
};
const known = (value: string | null | undefined) =>
  value && !/^(?:not published|unknown|see posting)$/i.test(value) ? value : null;

/**
 * One search result, without the summary, in about 150 tokens. Full records would fill an agent's context.
 */
export function compactJob(job: SearchedJob, now = Date.now()) {
  const posted = Date.parse(job.publishedAt || "");
  const { shownAsNewAt } = listingDates(job);
  return {
    id: job.id,
    title: job.title,
    company: job.company?.name ?? null,
    company_domain: job.company?.domain ?? null,
    stage: known(job.company?.stage),
    latest_raise: known(job.company?.latestFundingLabel),
    location: job.location,
    arrangement: known(job.remoteStatus),
    employment_type: known(job.employmentType),
    pay: known(job.compensation),
    posted_on: job.publishedAt?.slice(0, 10) ?? null,
    posted_days_ago: Number.isFinite(posted) ? Math.max(0, Math.floor((now - posted) / 86_400_000)) : null,
    first_seen_on: job.firstSeenAt.slice(0, 10),
    // Only when it says something: an old job that job sites can show as new.
    ...(shownAsNewAt ? { updated_as_new_on: shownAsNewAt.slice(0, 10) } : {}),
    ...describeRequirements(job),
    url: job.canonicalUrl,
  };
}

type JobHistoryInput = {
  dates: ListingDates;
  job: { firstSeenAt: string; lastVerifiedAt?: string | null; closedAt?: string | null; status: string };
  events: ReadonlyArray<{ type: string; at: string; what: string }>;
};

/** The life of one posting as dates, with no judgment about the company. */
export function jobHistory({ dates, job, events }: JobHistoryInput) {
  const day = (iso: string | null | undefined) => iso?.slice(0, 10) ?? null;
  const known: Record<string, string> = {
    careers_page: "the employer's own publish date", first_seen: "the day OH SHI first saw it", linkedin: "the LinkedIn posting",
  };
  return {
    first_listed_on: day(dates.firstListedAt),
    first_listed_source: dates.firstListedBasis ? known[dates.firstListedBasis] : null,
    first_seen_by_ohshi_on: day(job.firstSeenAt),
    updated_as_new_on: day(dates.shownAsNewAt),
    shown_as_new_on_linkedin_on: day(dates.linkedinShownAsNewAt),
    last_checked_open_on: job.status === "verified_open" ? day(job.lastVerifiedAt) : null,
    closed_on: day(job.closedAt),
    events: events.map(({ type, at, what }) => ({ on: day(at), event: type.replace(/^job_/, ""), what })),
  };
}

const str = (description: string) => ({ type: "string", description });
const int = (description: string, maximum = 100) => ({ type: "integer", minimum: 1, maximum, description });

export type McpHandlers = {
  searchJobs(params: URLSearchParams): Promise<unknown>;
  /** Optional: one job with all its facts and its history. */
  getJob?(id: string): Promise<unknown>;
  getCompany(key: string): Promise<unknown>;
  listRaises(days: number, limit: number): Promise<unknown>;
  listChanges(params: URLSearchParams): Promise<unknown>;
  getTrackers(input: { company?: string; view: "expected" | "posting_age"; limit: number }): Promise<unknown>;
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
      title: "Search startup jobs",
      description: "Search open startup jobs in the US and Canada, read from the employers' own job boards. q takes a plain sentence ('GTM engineer New York City', 'sales at a climate startup over $120K', 'I like fixing problems for customers') or job titles separated by 'or'. You know the person, so exact titles give the best results: 'I want to help a founder run the company' becomes q='chief of staff or founder associate or business operations'. understood_as shows how q was read; check it, and use the filters when it is wrong. Results can include postings with a close meaning (matched_by says which). When no_match is present, no job fits: tell the person that sentence first, then show the jobs as the closest ones with why_not_a_full_match; a job that is only older is still open and can be a good answer. When no_exact_title is present, say so too, and offer jobs_with_that_title with their age. A broad request such as 'find me the best opportunities' needs the person's roles, places and interests: use what you know about them, and if you know none of it, ask one short question before you search. Then search once per kind of role. An answer holds up to 30 candidates, and some do not fit: compare each one with every wish of the person (summary gives the facts in our words), drop the misfits, show at most 10 and say why each one fits. If few fit, show few. Results cover the last 14 days, or 30 when those give nothing, best match first; older_or_undated_jobs counts the rest. Send what you know about the person as filters: hide_no_sponsorship if they need a visa sponsor, hide_us_persons_only if they are not a US citizen or green card holder, max_years for their experience, exclude_companies for companies they do not want. Visa, citizenship and experience are read from the posting text by simple rules. 'not stated' means that the posting says nothing: it is not a 'no', so keep those jobs and tell the person. For a person who needs a sponsor, company_past_h1b gives past US government records about the company, not about this job: an approval count (new petitions and renewals) with the latest fiscal year, or 'no record found', which is also not a 'no' (the company can be new or use another legal name). It is history, not a promise. Results are short; call get_job for all facts and the history of the posting, and open url for the text of the employer, before you recommend a job. updated_as_new_on means that an older job was updated later, so other job sites can show it as new. Give the person the url (the employer's own page, where they apply) and say how old the posting is (posted_days_ago). OH SHI gives facts and links only: it does not apply, write messages or look up contacts. Never send a resume, a name or contact details to it: the matching is your work.",
      inputSchema: { type: "object", properties: {
        q: str("A plain sentence, or job titles separated by 'or'. No personal details"), company: str("Company slug"), role_family: str("Role family"),
        location: str("City, state or province, for example 'New York'. More than one: 'New York or San Francisco'; 'New York or Remote' also gives remote jobs"), country: str("us | ca | not_stated"), remote_status: str("remote | hybrid | onsite"), has_pay: str("true = only jobs whose posting states pay"),
        min_pay: { type: "integer", minimum: 0, maximum: 10000000, description: "Lowest yearly pay in thousands of dollars (120), or in dollars (120000): 120 = the top of the stated range is $120K or more. Leaves out jobs that state no pay (about half); the answer counts them" },
        entry_level: str("true = for the first years of work: no senior titles, at most 2 years of experience asked"), posted_within_days: { type: "integer", minimum: 0, maximum: 3650, description: "Only jobs the employer posted in this many days. Default 14; 0 = any age, also jobs with no posting date" },
        posted_since: str("ISO date, in place of posted_within_days"), new_since: str("ISO date: only jobs OH SHI first saw after it. A new board brings old jobs, so prefer posted_since"), stage: str("early (= Seed and Series A) | unknown | Seed | Series A | ... Most companies have no known stage, so this hides many jobs"), 
        visa: str("offered | limited | not_offered | not_stated. Few postings state it, so 'offered' hides most jobs; prefer hide_no_sponsorship"),
        hide_no_sponsorship: str("true = drop jobs whose posting refuses visa sponsorship; keeps 'not stated'"),
        hide_us_persons_only: str("true = drop jobs for US citizens or US persons only; keeps 'not stated'"),
        max_years: { type: "integer", minimum: 0, maximum: 50, description: "Drop jobs that ask for more years of experience than this; keeps 'not stated'" },
        exclude_companies: str("Companies to leave out: names or domains, separated by commas, at most 200. Used for this request only, not stored"),
        posting_kind: str("role (one real opening) | open_application ('General application', 'Create your own role': the person pitches what they want to do) | role_pool (standing pool for one role or team) | pitch (both of the last two). Default: all kinds"),
        sort: str("newest_match (default: best match first, then newest) | signal (one job per company first) | posted (newest posting first) | listed | comp_high"),
        limit: int("Candidates to check, default 30", 100),
        offset: { type: "integer", minimum: 0, description: "next_offset from the previous answer, for more results" },
      } },
      run: (args) => {
        const params = new URLSearchParams();
        for (const key of ["q", "company", "role_family", "location", "country", "remote_status", "has_pay", "new_since", "posted_since", "posted_within_days", "offset", "stage", "sort",
          "visa", "hide_no_sponsorship", "hide_us_persons_only", "max_years", "min_pay", "entry_level", "exclude_companies", "posting_kind"]) {
          // Agents also send true, 3 or ["a", "b"]; dropping them would hide a filter that was asked for.
          const value = Array.isArray(args[key]) ? args[key].join(",") : args[key];
          if (["string", "number", "boolean"].includes(typeof value) && value !== "") params.set(key, String(value));
        }
        params.set("limit", String(clampInt(args.limit, 30, 100)));
        return handlers.searchJobs(params);
      },
    },
    ...(handlers.getJob ? [{
      name: "get_job",
      title: "Get one job",
      description: "One job by id from search_jobs, with its facts (pay, experience, visa and citizenship rules, tools and skills that the posting names) and its history: when it was first listed, when an update made it look new again, when it closed, and each change that OH SHI saw. The dates are facts, not proof that a job is real or not. The employer's own text is only at url: open that page to check a rule or to read about the work.",
      inputSchema: { type: "object", required: ["id"], properties: { id: str("Job id") } },
      run: (args: Record<string, unknown>) => handlers.getJob!(String(args.id || "")),
    }] : []),
    {
      name: "get_company",
      title: "Get one company",
      description: "One company with its open jobs, latest raise, past H-1B sponsorship (company_past_h1b: history from US government records, not a promise), Expected-hiring window, next roles and posting_age (how long its postings are open). tracker.next_roles gives the 3 types of role (such as sales or operations, not exact titles) that the company will most probably post in the next 30 days, each with a tested percentage, how it compares with a typical startup, and the reason. early_signal is the most probable type with no open job: weak evidence, so say that to the person. It is about job posts, not hires.",
      inputSchema: { type: "object", required: ["company"], properties: { company: str("Company slug, id or domain") } },
      run: (args) => handlers.getCompany(String(args.company || "")),
    },
    {
      name: "list_raises",
      title: "List startup raises",
      description: "US and Canada startup raises from SEC Form D, news and X, newest first.",
      inputSchema: { type: "object", properties: { days: int("Lookback in days, default 30", 365), limit: int("Results, default 50") } },
      run: (args) => handlers.listRaises(clampInt(args.days, 30, 365), clampInt(args.limit, 50, 100)),
    },
    {
      name: "list_changes",
      title: "List recent changes",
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
      title: "Get hiring trackers",
      description: "Hiring trackers. view=expected lists companies likely to start posting soon; view=posting_age lists the companies with the most long-open or repeated postings, with the numbers behind it. A long-open posting can have good reasons, so do not call a company dishonest. Each company has next_roles: the 3 most probable roles for its next posts in 30 days, plus early_signal (weak evidence) for a role that is not listed. Pass company for one company.",
      inputSchema: { type: "object", properties: { company: str("Company domain"), view: { type: "string", enum: ["expected", "posting_age"] }, limit: int("Results, default 25") } },
      run: (args) => handlers.getTrackers({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
        view: args.view === "posting_age" || args.view === "ghost" ? "posting_age" : "expected",
        limit: clampInt(args.limit, 25, 100),
      }),
    },
    {
      name: "list_x_signals",
      title: "List hiring posts from X",
      description: "What X says in the last 14 days. kind=hiring: a person at the company wrote that they hire; these are the X posts that the website shows too. kind=raise: a company announced a round; it names no person. Signals, not verified openings.",
      inputSchema: { type: "object", properties: { company: str("Company domain"), limit: int("Results, default 25") } },
      run: (args) => handlers.listXSignals({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
        limit: clampInt(args.limit, 25, 100),
      }),
    },
    ...(handlers.getCoverage ? [{
      name: "get_coverage",
      title: "Get data coverage",
      description: "How much OH SHI covers and how fresh it is: verified open jobs, active companies, last refresh time, discovery funnel and current source failures.",
      inputSchema: { type: "object", properties: {} },
      run: () => handlers.getCoverage!(),
    }] : []),
    ...(handlers.listBoards ? [{
      name: "list_boards",
      title: "List job boards",
      description: "Job boards OH SHI checks, with last and next check time, check tier, failures and each company's board status (board_active, board_failing, board_quarantined, board_pending, no_board). Pass company (id) to narrow.",
      inputSchema: { type: "object", properties: { company: str("Company id") } },
      run: (args: Record<string, unknown>) => handlers.listBoards!({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
      }),
    }] : []),
    ...(handlers.getPipelineHealth ? [{
      name: "get_pipeline_health",
      title: "Check data freshness",
      description: "Last refresh run (status and alarms), canary boards and the rules for check cadence and job closure (a job closes after 2 clean misses). Use it to judge whether data is trustworthy right now.",
      inputSchema: { type: "object", properties: {} },
      run: () => handlers.getPipelineHealth!(),
    }] : []),
  ];
}

/** Our own messages help the agent. Any other error can hold database details, so it goes to our log only. */
function toolError(error: unknown) {
  const { name, message } = error instanceof Error ? error : { name: "", message: "" };
  if (/^(?:JobSearchError|ChangeFeedError)$/.test(name) || message === PAUSE_TEXT || message === BUSY_TEXT) return message;
  console.error("An MCP tool failed.", error);
  return "The tool failed. Try again in a minute.";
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
        instructions: "Read-only. OH SHI lists startup jobs and does not know the person: use what you know about them, or ask. Verified jobs come from employers' own boards; X and LinkedIn items are signals. Expected windows and posting_age scores are estimates with their basis included. Jobs carry a market label (us, remote_us, canada, remote_canada, us_and_canada, remote, other). Check get_pipeline_health before relying on freshness.",
      } };
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: tools.map(({ name, title, description, inputSchema }) => ({
        name, title, description, inputSchema,
        // ChatGPT asks the person to confirm each call of a tool without this hint.
        annotations: { title, readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      })) } };
    case "tools/call": {
      const name = String(message.params?.name || "");
      const tool = tools.find((item) => item.name === name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`);
      try {
        const value = await tool.run((message.params?.arguments as Record<string, unknown>) || {});
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(value) }], isError: false } };
      } catch (error) {
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: isDatabaseBusy(error) ? BUSY_TEXT : toolError(error) }], isError: true } };
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${message.method}`);
  }
}

/** HTTP wrapper: POST one message or a batch; GET is not offered (no server stream). */
const MAX_BATCH = 20;
/** A search with 200 excluded companies is about 5 KB. */
const MAX_BODY = 200_000;

/** `mayCall` is asked before each tool call, so that one request with many calls is not a way around the limit. */
export async function handleMcpHttp(request: Request, tools: McpTool[], mayCall: () => Promise<boolean> = async () => true) {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  if (request.method === "GET") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return Response.json(rpcError(null, -32600, "The request is too large"), { status: 413, headers });
    body = JSON.parse(text);
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error"), { status: 400, headers });
  }
  const messages = Array.isArray(body) ? body : [body];
  if (messages.length > MAX_BATCH) return Response.json(rpcError(null, -32600, `At most ${MAX_BATCH} messages in one request`), { status: 400, headers });
  const answer = async (message: RpcRequest) => message?.method === "tools/call" && message.id !== undefined && !await mayCall()
    ? { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: BUSY_TEXT }], isError: true } }
    : handleMcpMessage(message, tools);
  const replies = (await Promise.all(messages.map((message) => answer(message as RpcRequest)))).filter(Boolean);
  if (!replies.length) return new Response(null, { status: 202, headers });
  return new Response(JSON.stringify(Array.isArray(body) ? replies : replies[0]), { status: 200, headers });
}
