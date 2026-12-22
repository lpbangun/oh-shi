import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { setTestCanary } from "@/lib/pipeline-status";

export const dynamic = "force-dynamic";

// Switch the deliberately broken test canary on or off (ingest token
// required). On: the next refresh must turn red with a canary_failed alarm.
// It switches itself off after 24 hours. Body: {"broken": true|false}.
export async function POST(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  if (!runtime.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${runtime.INGEST_TOKEN}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Body must be valid JSON." }, { status: 400 });
  }
  const broken = (body as { broken?: unknown })?.broken;
  if (typeof broken !== "boolean") {
    return Response.json({ error: "Body must be {\"broken\": true|false}." }, { status: 400 });
  }
  await ensureDatabase();
  const state = await setTestCanary(env.DB, broken, new Date().toISOString());
  return Response.json(state, { headers: { "Cache-Control": "no-store" } });
}
