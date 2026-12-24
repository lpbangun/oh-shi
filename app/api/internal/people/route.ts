import { env } from "cloudflare:workers";
import { ingestDenied } from "@/lib/radar/auth";
import {
  deletePerson, hidePerson, persistPool, persistStatements, readPool, readStatements, validatePoolPerson, validateStatement,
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
  return Response.json({ pool: await readPool(env.DB), statements: await readStatements(env.DB, WINDOW_DAYS) }, { headers });
}

/** {kind: "pool" | "statements", records} or {kind: "hide" | "delete", handle}. A bad record rejects the whole batch. */
export async function POST(request: Request) {
  const refusal = denied(request);
  if (refusal) return refusal;
  let body: { kind?: string; records?: unknown[]; handle?: string };
  try { body = await request.json(); } catch {
    return Response.json({ error: "Body must be valid JSON." }, { status: 400, headers });
  }
  if (body.kind === "hide" || body.kind === "delete") {
    if (!/^@?[A-Za-z0-9_]{1,15}$/.test(body.handle || "")) return Response.json({ error: "handle is required." }, { status: 400, headers });
    if (body.kind === "delete") return Response.json({ kind: "delete", deleted: await deletePerson(env.DB, body.handle!) }, { headers });
    await hidePerson(env.DB, body.handle!);
    return Response.json({ kind: "hide", stored: 1 }, { status: 202, headers });
  }
  if (body.kind !== "pool" && body.kind !== "statements") return Response.json({ error: "Unknown kind." }, { status: 400, headers });
  const records = Array.isArray(body.records) ? body.records : [];
  if (records.length > BATCH_LIMIT) return Response.json({ error: `At most ${BATCH_LIMIT} records per batch.` }, { status: 400, headers });
  const parsed = records.map((record) => body.kind === "pool" ? validatePoolPerson(record) : validateStatement(record));
  const errors = parsed.flatMap((result, index) => typeof result === "string" ? [{ index, field: result }] : []);
  if (errors.length) return Response.json({ error: "Invalid records; nothing written.", errors }, { status: 400, headers });
  const stored = body.kind === "pool"
    ? await persistPool(env.DB, parsed as PoolPerson[])
    : await persistStatements(env.DB, parsed as HiringStatement[]);
  return Response.json({ kind: body.kind, stored }, { status: 202, headers });
}
