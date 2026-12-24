import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { indexJobVectors, meaningModel } from "@/lib/meaning-search";

export const dynamic = "force-dynamic";

// Read open jobs for search by meaning (ingest token required), inside the free
// daily allowance. Body: {"limit": 1-500}. Repeat until not_indexed_yet is 0, or
// until stopped is set; then go on after 00:00 UTC.
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!env.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers });
  }
  const model = meaningModel(env);
  if (!model) return Response.json({ error: "Search by meaning is off." }, { status: 503, headers });
  const body = await request.json().catch(() => ({})) as { limit?: unknown } | null;
  const limit = Math.min(500, Math.max(1, Math.trunc(Number(body?.limit)) || 300));
  await ensureDatabase();
  return Response.json(await indexJobVectors(env.DB, model, limit), { headers });
}
