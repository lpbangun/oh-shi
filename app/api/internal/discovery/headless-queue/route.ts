import { env } from "cloudflare:workers";
import { headlessQueue } from "@/lib/headless-discovery";
import { ingestDenied } from "@/lib/radar/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  const denied = ingestDenied(request, runtime.INGEST_TOKEN);
  if (denied) return denied;
  const limit = Number(new URL(request.url).searchParams.get("limit")) || 150;
  const rows = await headlessQueue(env.DB, limit);
  return Response.json({ rows }, { headers: { "Cache-Control": "no-store" } });
}
