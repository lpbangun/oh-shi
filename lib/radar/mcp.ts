import { describeRequirements } from "../job-requirements";
import { listingDates, type ListingDates } from "../listing-dates";
import { PAUSE_TEXT } from "../daily-stop";
import { BUSY_TEXT } from "../request-limits";
import { isDatabaseBusy } from "../watched-db";
import { parseRoundRange, ROUND_STOPS, type RoundRange } from "../raise-rounds";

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
  listRaises(days: number, limit: number, quiet: boolean, filter: { rounds: RoundRange | null; named: boolean }): Promise<unknown>;
  getTrackers(input: { company?: string; view: "expected" | "posting_age"; limit: number }): Promise<unknown>;
  listXSignals(input: { company?: string; limit: number }): Promise<unknown>;
  /** Optional: how much we cover and how fresh it is. */
  getCoverage?(): Promise<unknown>;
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
      description: "Finds open jobs at startups in the US and Canada, read from the employers' own job boards. Use it when a person looks for a startup job by kind of work, place, pay, experience or visa needs. q takes job titles with 'or' between them, which is the most exact ('chief of staff or founder associate'), or a plain sentence ('sales at a climate startup over $120K'). An answer holds up to 30 candidates from the last 14 days, or 30 days when those give nothing, best match first. Each job has the facts of its posting (pay, place, experience, visa rules), its age (posted_days_ago) and url, the employer's own page. understood_as shows how q was read. matched_by says if the words or only the meaning match. When no job fits, no_match says so and the closest jobs follow, each with why_not_a_full_match. 'not stated' means that the posting says nothing, which is not a 'no'. The search needs no name, contact details or resume. The answer has unstated: how many jobs fit all else but are hidden because they state no pay or no years (null when no such filter is set or include_unstated is on).",
      inputSchema: { type: "object", properties: {
        q: str("A plain sentence, or job titles separated by 'or'. No personal details"), company: str("Company slug"), role_family: str("Role family"),
        location: str("City, state or province, for example 'New York'. More than one: 'New York or San Francisco'; 'New York or Remote' also gives remote jobs"), country: str("us | ca | not_stated"), remote_status: str("remote | hybrid | onsite"), has_pay: str("true = only jobs whose posting states pay"),
        min_pay: { type: "integer", minimum: 0, maximum: 10000000, description: "Lowest yearly pay in thousands of dollars (120), or in dollars (120000): 120 = the top of the stated range is $120K or more. Leaves out jobs that state no pay (about half) unless include_unstated=true; the answer counts them" },
        max_pay: { type: "integer", minimum: 0, maximum: 10000000, description: "Highest yearly pay in thousands of dollars (160), or in dollars (160000): 160 = the bottom of the stated range is $160K or less. Leaves out jobs that state no pay (about half) unless include_unstated=true; the answer counts them" },
        entry_level: str("true = for the first years of work: no senior titles, at most 2 years of experience asked"), posted_within_days: { type: "integer", minimum: 0, maximum: 3650, description: "Only jobs the employer posted in this many days. Default 14; 0 = any age, also jobs with no posting date" },
        posted_since: str("ISO date, in place of posted_within_days"), new_since: str("ISO date: only jobs OH SHI first saw after it. A new board brings old jobs, so prefer posted_since"), stage: str("early (= Seed and Series A) | unknown | Seed | Series A | Bootstrapped (only companies that say so themselves) | ... Most companies have no known stage, so this hides many jobs"), 
        visa: str("offered | limited | not_offered | not_stated. Few postings state it, so 'offered' hides most jobs; prefer hide_no_sponsorship"),
        hide_no_sponsorship: str("true = drop jobs whose posting refuses visa sponsorship; keeps 'not stated'"),
        hide_us_persons_only: str("true = drop jobs for US citizens or US persons only; keeps 'not stated'"),
        max_years: { type: "integer", minimum: 0, maximum: 50, description: "Drop jobs that ask for more years of experience than this; keeps 'not stated'" },
        my_years: { type: "integer", minimum: 0, maximum: 10, description: "Years of experience the person has, 0 to 10 (10 = 10 or more). Gives jobs that ask for this many years or up to 2 fewer. 0 = jobs that ask for at most 1 year, those that ask for none first. Leaves out postings that state no years (about 4 in 10); the answer counts them; include_unstated=true adds them." },
        include_unstated: str("true = also keep jobs that state no pay or no years when min_pay, max_pay or my_years asks for them; a job with a stated value outside the range never matches"),
        exclude_companies: str("Companies to leave out: names or domains, separated by commas, at most 200. Used for this request only, not stored"),
        posting_kind: str("role (one real opening) | open_application ('General application', 'Create your own role': the person pitches what they want to do) | role_pool (standing pool for one role or team) | pitch (both of the last two) | on_call (freelance, 1099, per diem, PRN) | any. Default: role, unless q asks for one of the others"),
        sort: str("newest_match (default: best match first, then newest) | signal (one job per company first) | posted (newest posting first) | listed | comp_high"),
        limit: int("Candidates to check, default 30", 100),
        offset: { type: "integer", minimum: 0, description: "next_offset from the previous answer, for more results" },
      } },
      run: (args) => {
        const params = new URLSearchParams();
        for (const key of ["q", "company", "role_family", "location", "country", "remote_status", "has_pay", "new_since", "posted_since", "posted_within_days", "offset", "stage", "sort",
          "visa", "hide_no_sponsorship", "hide_us_persons_only", "max_years", "my_years", "include_unstated", "min_pay", "max_pay", "entry_level", "exclude_companies", "posting_kind"]) {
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
      description: "Gives one job by its id from search_jobs, with the facts of the posting (pay, experience, visa and citizenship rules, tools and skills that it names) and its history: when it was first listed, when an update made it look new again, when it closed, and each change that OH SHI saw. The dates are facts, not proof that a job is real or not. The employer's own text is only at url. Use it for more detail on one search result.",
      inputSchema: { type: "object", required: ["id"], properties: { id: str("Job id") } },
      run: (args: Record<string, unknown>) => handlers.getJob!(String(args.id || "")),
    }] : []),
    {
      name: "get_company",
      title: "Get one company",
      description: "Gives one company by its web domain: its open jobs, latest raises, recent changes, past H-1B approvals (history from US government records, not a promise), the types of role that it will most probably post in the next 30 days with a tested percentage and the reason, and how long its postings are open. Use it when a person asks about one startup. The forecasts are estimates about job posts, not facts.",
      inputSchema: { type: "object", required: ["company"], properties: { company: str("Company web domain, for example acme.com") } },
      run: (args) => handlers.getCompany(String(args.company || "")),
    },
    {
      name: "list_raises",
      title: "List startup raises",
      description: "Lists startups in the US and Canada that raised money, newest first, from SEC Form D and news, with round, amount, date and sources. Use it when a person wants to know who raised recently and can start to hire. has_open_jobs marks a company with open jobs that OH SHI found. quiet_raise marks a raise that we know only from an SEC filing, at a company with open jobs: we found no news story, but one can exist. likely_next_roles is an estimate of the types of role that the company will post in the next 30 days. round_from and round_to set a range of round stops (the last stop also holds growth rounds and IPOs); a raise with an unknown round is in no range, estimated rounds are included unless named=true, and named=true keeps only rounds that a source named.",
      inputSchema: { type: "object", properties: {
        days: int("Lookback in days, default 30", 365), limit: int("Results, default 25"), quiet: { type: "boolean", description: "Only quiet raises" },
        round_from: { type: "string", enum: ROUND_STOPS.map((stop) => stop.key), description: "Lowest round stop key; the last key also holds growth rounds and IPOs" },
        round_to: { type: "string", enum: ROUND_STOPS.map((stop) => stop.key), description: "Highest round stop key; the last key also holds growth rounds and IPOs" },
        named: { type: "boolean", description: "Only rounds that a source named; no estimate from the amount of an SEC filing" },
      } },
      run: (args) => handlers.listRaises(clampInt(args.days, 30, 365), clampInt(args.limit, 25, 100), args.quiet === true, {
        rounds: parseRoundRange({
          round_from: typeof args.round_from === "string" ? args.round_from : undefined,
          round_to: typeof args.round_to === "string" ? args.round_to : undefined,
        }),
        named: args.named === true,
      }),
    },
    {
      name: "get_trackers",
      title: "List hiring forecasts and long-open jobs",
      description: "Lists companies by hiring pattern. view=expected: startups with a recent raise that will probably start to post jobs soon, with the time window and its basis. view=posting_age: companies with the most long-open or repeated postings, with the numbers behind it; a posting can stay open for good reasons. With company, it gives both for one company. The results are estimates.",
      inputSchema: { type: "object", properties: { company: str("Company domain"), view: { type: "string", enum: ["expected", "posting_age"] }, limit: int("Results, default 10", 50) } },
      run: (args) => handlers.getTrackers({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
        view: args.view === "posting_age" || args.view === "ghost" ? "posting_age" : "expected",
        limit: clampInt(args.limit, 10, 50),
      }),
    },
    {
      name: "list_x_signals",
      title: "List hiring posts from X",
      description: "Lists public posts on X from the last 14 days. kind=hiring: a person at the company wrote that they hire, with the roles and the link to the post. kind=raise: a company announced a round. Use it to find hiring news that can be missing from job boards. A post is a signal, not a checked opening.",
      inputSchema: { type: "object", properties: { company: str("Company domain"), limit: int("Results, default 25") } },
      run: (args) => handlers.listXSignals({
        company: typeof args.company === "string" && args.company ? args.company : undefined,
        limit: clampInt(args.limit, 25, 100),
      }),
    },
    ...(handlers.getCoverage ? [{
      name: "get_coverage",
      title: "Get data coverage",
      description: "Gives the number of open jobs and companies in OH SHI, the jobs added in the last 24 hours, and the time of the last check of the job boards. Use it when a person asks how large or how fresh the data is.",
      inputSchema: { type: "object", properties: {} },
      run: () => handlers.getCoverage!(),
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
        instructions: "OH SHI lists open startup jobs in the US and Canada from the employers' own job boards. It is read-only and gives facts and links: it does not apply, write messages or look up contacts. It does not know the person, so the match with their wishes happens in this chat. A broad wish such as 'find me the best opportunities' needs their kind of work and place first. One search for each kind of role gives the best results, with exact job titles in q. The candidates of a search do not all fit; an answer with few jobs that fit, each with its link, its age and the reason, is better than a long list. When no_match or no_exact_title is present, the person should hear that before the closest jobs. Filters for a person: hide_no_sponsorship (needs a visa sponsor), hide_us_persons_only (not a US citizen or green card holder), my_years, max_years, include_unstated, exclude_companies. company_past_h1b is history from US government records: 'no record found' is not a 'no'. updated_as_new_on marks an older job that was updated later. Forecasts and posting_age are estimates.",
      } };
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: tools.map(({ name, title, description, inputSchema }) => ({
        name, title, description, inputSchema,
        // openWorldHint is false: a tool reads only our own database, never a web page or another service.
        // ChatGPT asks the person to confirm each call of a tool without this hint.
        annotations: { title, readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      })) } };
    case "tools/call": {
      const name = String(message.params?.name || "");
      const tool = tools.find((item) => item.name === name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`);
      const given = (message.params?.arguments as Record<string, unknown>) || {};
      const missing = ((tool.inputSchema.required as string[] | undefined) ?? []).filter((key) => !String(given[key] ?? "").trim());
      if (missing.length) return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `${name} needs a value for: ${missing.join(", ")}.` }], isError: true } };
      try {
        const value = await tool.run(given);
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
