import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { MAX_OLD_LINKS, readOldLinks, saveOldLinks } from "@/lib/old-link-store";

export const dynamic = "force-dynamic";

// Job ids of the first ohshi.work site (ingest token required). Body: {"links": [...]}.
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!env.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers });
  }
  const body = await request.json().catch(() => null) as { links?: unknown } | null;
  const links = readOldLinks(body?.links);
  if (!links) return Response.json({ error: `links must be 1 to ${MAX_OLD_LINKS} complete rows.` }, { status: 400, headers });
  await ensureDatabase();
  return Response.json({ saved: await saveOldLinks(env.DB, links) }, { headers });
}
