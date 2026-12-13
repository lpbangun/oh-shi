import { env } from "cloudflare:workers";
import { applyHeadlessResult, ensureHeadlessSchema, parseHeadlessResults } from "@/lib/headless-discovery";
import { ingestDenied } from "@/lib/radar/auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  const denied = ingestDenied(request, runtime.INGEST_TOKEN);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const results = parseHeadlessResults(body);
  if (!results) return Response.json({ error: "Invalid results payload." }, { status: 400 });
  await ensureHeadlessSchema(env.DB);
  const now = new Date().toISOString();
  const outcomes: Array<{ domain: string; outcome: string }> = [];
  for (const result of results) {
    try {
      outcomes.push({ domain: result.domain, outcome: await applyHeadlessResult(env.DB, result, now) });
    } catch (error) {
      outcomes.push({ domain: result.domain, outcome: `failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 120)}` });
    }
  }
  return Response.json({ outcomes }, { headers: { "Cache-Control": "no-store" } });
}
