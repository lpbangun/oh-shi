import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { forgetCopies } from "@/lib/home/saved-copy";
import { ingestDenied } from "@/lib/radar/auth";

export const dynamic = "force-dynamic";

/** Browser tests drop a saved home copy before they add data, so the next view reads the new rows. */
export async function POST(request: Request) {
  const denied = ingestDenied(request, (env as typeof env & { INGEST_TOKEN?: string }).INGEST_TOKEN);
  if (denied) return denied;
  const headers = { "Cache-Control": "no-store" };
  const body = await request.json().catch(() => null) as { name?: unknown } | null;
  const name = body?.name;
  if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name)) {
    return Response.json({ error: "Send the name of a saved copy." }, { status: 400, headers });
  }
  await ensureDatabase();
  const result = await env.DB.prepare("DELETE FROM app_meta WHERE key LIKE ? OR key LIKE ?")
    .bind(`copy:%:${name}`, `copy:%:${name}:claim`).run();
  forgetCopies();
  return Response.json({ name, removed: result.meta.changes || 0 }, { headers });
}
