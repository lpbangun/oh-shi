import { env } from "cloudflare:workers";
import { answerRemoval, hiddenToday, MANY_HIDDEN, readRemovals } from "@/lib/people/removals";
import { ingestDenied } from "@/lib/radar/auth";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const denied = (request: Request) => ingestDenied(request, (env as typeof env & { INGEST_TOKEN?: string }).INGEST_TOKEN);

/** The requests that are not finished. "?view=count" gives only how many wait for an answer, and if many people were hidden today, for jobs with a public log. */
export async function GET(request: Request) {
  const refusal = denied(request);
  if (refusal) return refusal;
  const requests = await readRemovals(env.DB);
  const waiting = requests.filter((row) => row.status === "open").length;
  return Response.json(new URL(request.url).searchParams.get("view") === "count" ? { waiting, many_hidden: await hiddenToday(env.DB) >= MANY_HIDDEN } : { waiting, requests }, { headers });
}

/** {id, answer: "done" | "refused"} */
export async function POST(request: Request) {
  const refusal = denied(request);
  if (refusal) return refusal;
  const body = await request.json().catch(() => null) as { id?: unknown; answer?: unknown } | null;
  const answer = body?.answer;
  if (typeof body?.id !== "string" || (answer !== "done" && answer !== "refused")) return Response.json({ error: "Send id and answer (done or refused)." }, { status: 400, headers });
  const found = await answerRemoval(env.DB, body.id, answer);
  return Response.json(found ? { id: body.id, answer } : { error: "No such request waits." }, { status: found ? 200 : 404, headers });
}
