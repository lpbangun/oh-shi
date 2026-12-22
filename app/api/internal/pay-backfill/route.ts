import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { backfillPayRanges } from "@/lib/pay-backfill";

export const dynamic = "force-dynamic";

// Fill pay on stored jobs from their saved text (ingest token required).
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
  return Response.json(await backfillPayRanges(env.DB, after, limit), {
    headers: { "Cache-Control": "no-store" },
  });
}
