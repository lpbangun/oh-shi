import { env } from "cloudflare:workers";
import { ingestDenied } from "@/lib/radar/auth";
import {
  deletePerson, expirePosts, HANDLE, hidePerson, persistPool, persistStatements, readPool, readStatements, reviewStatements, validatePoolPerson, validateStatement,
  type HiringStatement, type PoolPerson,
} from "@/lib/people/store";
import { WINDOW_DAYS } from "@/lib/people/scan";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const BATCH_LIMIT = 500;

const denied = (request: Request) =>
  ingestDenied(request, (env as typeof env & { INGEST_TOKEN?: string }).INGEST_TOKEN);

/** What the daily scan needs: the people to read and the statements to check again. */
export async function GET(request: Request) {
  const refusal = denied(request);
  if (refusal) return refusal;
  const now = new Date();
  await expirePosts(env.DB, now); // the board refresh does this each day too (lib/people/tidy.ts)
  return Response.json({
    pool: await readPool(env.DB), statements: await readStatements(env.DB, WINDOW_DAYS, now), held: await readStatements(env.DB, WINDOW_DAYS, now, true),
  }, { headers });
}

/** {kind: "pool" | "statements", records, hold?}, {kind: "review", approve, reject} or {kind: "hide" | "delete", handle}. A bad record rejects the whole batch. */
export async function POST(request: Request) {
  const refusal = denied(request);
  if (refusal) return refusal;
  let body: { kind?: string; records?: unknown[]; hold?: boolean; approve?: unknown; reject?: unknown; handle?: string };
  try { body = await request.json(); } catch {
    return Response.json({ error: "Body must be valid JSON." }, { status: 400, headers });
  }
  if (body.kind === "hide" || body.kind === "delete") {
    if (!HANDLE.test((body.handle || "").replace(/^@/, ""))) return Response.json({ error: "handle is required." }, { status: 400, headers });
    if (body.kind === "delete") return Response.json({ kind: "delete", deleted: await deletePerson(env.DB, body.handle!) }, { headers });
    await hidePerson(env.DB, body.handle!);
    return Response.json({ kind: "hide", stored: 1 }, { status: 202, headers });
  }
  if (body.kind === "review") {
    const ids = (value: unknown) => (Array.isArray(value) ? value : []).map(String);
    const approve = ids(body.approve), reject = ids(body.reject);
    if (approve.length + reject.length > BATCH_LIMIT || [...approve, ...reject].some((id) => !/^\d{5,25}$/.test(id))) return Response.json({ error: "Bad ids." }, { status: 400, headers });
    await reviewStatements(env.DB, approve, reject);
    return Response.json({ kind: "review", approved: approve.length, rejected: reject.length }, { status: 202, headers });
  }
  if (body.kind !== "pool" && body.kind !== "statements") return Response.json({ error: "Unknown kind." }, { status: 400, headers });
  const records = Array.isArray(body.records) ? body.records : [];
  if (records.length > BATCH_LIMIT) return Response.json({ error: `At most ${BATCH_LIMIT} records per batch.` }, { status: 400, headers });
  const parsed = records.map((record) => body.kind === "pool" ? validatePoolPerson(record) : validateStatement(record));
  const errors = parsed.flatMap((result, index) => typeof result === "string" ? [{ index, field: result }] : []);
  if (errors.length) return Response.json({ error: "Invalid records; nothing written.", errors }, { status: 400, headers });
  const stored = body.kind === "pool"
    ? await persistPool(env.DB, parsed as PoolPerson[])
    : await persistStatements(env.DB, parsed as HiringStatement[], undefined, body.hold === true);
  return Response.json({ kind: body.kind, stored }, { status: 202, headers });
}
