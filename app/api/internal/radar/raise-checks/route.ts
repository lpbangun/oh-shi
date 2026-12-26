import { env } from "cloudflare:workers";
import { ingestDenied } from "@/lib/radar/auth";
import { MAX_CHECKS, saveRaiseChecks, validateCheck, type RaiseCheck } from "@/lib/radar/raise-checks";

export const dynamic = "force-dynamic";

/** The raise lookup saves here what it found for each raise, and when. */
export async function POST(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  const denied = ingestDenied(request, runtime.INGEST_TOKEN);
  if (denied) return denied;
  const headers = { "Cache-Control": "no-store" };
  const body = await request.json().catch(() => null) as { checks?: unknown } | null;
  const checks = Array.isArray(body?.checks) ? body.checks.map(validateCheck) : [];
  if (!checks.length || checks.length > MAX_CHECKS) return Response.json({ error: `Provide 1 to ${MAX_CHECKS} checks.` }, { status: 400, headers });
  const errors = checks.flatMap((check, index) => typeof check === "string" ? [{ index, field: check }] : []);
  if (errors.length) return Response.json({ error: "Invalid checks; nothing written.", errors }, { status: 400, headers });
  await saveRaiseChecks(env.DB, checks as RaiseCheck[]);
  return Response.json({ saved: checks.length }, { status: 202, headers });
}
