import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { completeSponsors, MAX_SPONSORS, readSponsors, saveSponsors } from "@/lib/h1b";

export const dynamic = "force-dynamic";

// Past H-1B records from scripts/h1b/build_h1b.py (ingest token required).
// Body: {"run", "sponsors": [...]}, then {"run", "complete": true, "expected", "period"}.
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!env.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers });
  }
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const run = typeof body?.run === "string" ? body.run.slice(0, 100) : "";
  if (run && body?.complete === true && Number.isInteger(body.expected) && typeof body.period === "string" && body.period) {
    await ensureDatabase();
    const result = await completeSponsors(env.DB, run, Number(body.expected), body.period.slice(0, 100));
    return Response.json(result, { status: result.complete ? 200 : 409, headers });
  }
  const rows = readSponsors(body?.sponsors);
  if (!run || !rows) return Response.json({ error: `Send run and 1 to ${MAX_SPONSORS} complete sponsors.` }, { status: 400, headers });
  await ensureDatabase();
  return Response.json({ saved: await saveSponsors(env.DB, run, rows) }, { headers });
}
