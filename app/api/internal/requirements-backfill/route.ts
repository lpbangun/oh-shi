import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { backfillJobRequirements } from "@/lib/requirements-backfill";

export const dynamic = "force-dynamic";

// Read visa, citizenship and experience rules from saved job text (ingest token required).
// Body: {"after": "<job id>", "limit": 1-500}. Repeat with next_after until null.
export async function POST(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  if (!runtime.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${runtime.INGEST_TOKEN}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const body = await request.json().catch(() => ({})) as { after?: unknown; limit?: unknown } | null;
  const after = typeof body?.after === "string" ? body.after : "";
  const limit = Math.min(500, Math.max(1, Math.trunc(Number(body?.limit)) || 300));
  await ensureDatabase();
  return Response.json(await backfillJobRequirements(env.DB, after, limit), {
    headers: { "Cache-Control": "no-store" },
  });
}
