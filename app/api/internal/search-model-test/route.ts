import { env } from "cloudflare:workers";
import { AGENT_POSTED_DAYS, AGENT_WIDER_DAYS, findFullJobs } from "@/lib/agent-answer";
import { ensureDatabase } from "@/lib/data";
import { JobSearchError, parseJobSearch } from "@/lib/job-search";
import { ingestDenied } from "@/lib/radar/auth";
import { askSearchModel, candidateLine, PICK_PROMPT, pickedJobs, READ_PROMPT, readingToSearch, type Effort } from "@/lib/search-model";

export const dynamic = "force-dynamic";

const PARSE = { allowOffset: false, defaultPostedDays: AGENT_POSTED_DAYS, defaultSort: "newest_match" } as const;
/** Half from the model's reading, half from today's rules, so that a wrong reading does not hide every job. */
const FROM_READING = 20;
const CANDIDATES = 30;

/**
 * One sentence of the approved one-time test (ingest token required).
 * Body: {"sentence": "...", "low": true}. "low" also picks with low reasoning.
 * lib/search-model.ts holds the hard limit for all calls together.
 */
export async function POST(request: Request) {
  const denied = ingestDenied(request, env.INGEST_TOKEN);
  if (denied) return denied;
  const headers = { "Cache-Control": "no-store" };
  if (!env.AI) return Response.json({ error: "This deploy has no AI binding." }, { status: 503, headers });
  const body = await request.json().catch(() => null) as { sentence?: unknown; low?: unknown } | null;
  const sentence = typeof body?.sentence === "string" ? body.sentence.trim() : "";
  if (!sentence || sentence.length > 300) return Response.json({ error: "sentence must have 1 to 300 characters." }, { status: 400, headers });
  await ensureDatabase();
  const context = { database: env.DB, model: env.AI as unknown as Parameters<typeof askSearchModel>[0]["model"] };

  const find = async (params: URLSearchParams, wish: object, limit: number) => {
    const query = { ...parseJobSearch(params, { ...PARSE, defaultLimit: limit }), ...wish };
    return (await findFullJobs(query, { sentence: query.q, addCloseMeaning: true, widerPeriodDays: AGENT_WIDER_DAYS })).jobs.map(({ job }) => job);
  };
  const rules = find(new URLSearchParams({ q: sentence }), {}, CANDIDATES);
  const read = await askSearchModel(context, { system: READ_PROMPT, user: sentence, effort: "none", answerTokens: 250 });
  const searchStart = Date.now();
  const { params, wish } = readingToSearch(read.json);
  const asRead = read.json ? await find(params, wish, FROM_READING).catch((error) => {
    if (error instanceof JobSearchError) return [];
    throw error;
  }) : [];
  const byRules = await rules;
  const jobs = [...new Map([...asRead, ...byRules].map((job) => [job.id, job])).values()].slice(0, CANDIDATES);
  const searchMs = Date.now() - searchStart;
  const user = `Sentence: ${sentence}\n\n${jobs.map((job, index) => `${index + 1} ${candidateLine(job)}`).join("\n")}`;

  const picks = [];
  for (const effort of (body?.low === true ? ["none", "low"] : ["none"]) as Effort[]) {
    const { json, ...use } = await askSearchModel(context, { system: PICK_PROMPT, user, effort, answerTokens: 80 });
    picks.push({ effort, ...use, jobs: pickedJobs(json, jobs)?.map(({ id }) => id) ?? null });
  }
  return Response.json({
    sentence, read, searchMs, picks, rules: byRules.slice(0, 10).map(({ id }) => id),
    candidates: jobs.map((job) => ({ id: job.id, line: candidateLine(job, Date.now(), 200) })),
  }, { headers });
}
