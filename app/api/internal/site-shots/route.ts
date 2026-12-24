import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { saveShot, validateShot, wantedShots } from "@/lib/home/site-shots";
import { ensurePeopleSchema } from "@/lib/people/store";
import { ensureRadarSchema } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const refused = (request: Request) => (!env.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`
  ? Response.json({ error: "Unauthorized." }, { status: 401, headers }) : null);

/** The companies that need a picture (ingest token required). */
export async function GET(request: Request) {
  const no = refused(request);
  if (no) return no;
  const limit = Math.min(100, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 40));
  await ensureDatabase();
  await ensureRadarSchema(env.DB);
  await ensurePeopleSchema(env.DB);
  return Response.json({ domains: await wantedShots(env.DB, limit) }, { headers });
}

/** One picture: {"domain", "type": "image/webp", "image": base64, "takenAt"}. "image": null records a site that gave none. */
export async function POST(request: Request) {
  const no = refused(request);
  if (no) return no;
  const shot = validateShot(await request.json().catch(() => null));
  if (typeof shot === "string") return Response.json({ error: `Bad field: ${shot}` }, { status: 400, headers });
  await saveShot(env.DB, shot);
  return Response.json({ saved: shot.domain }, { headers });
}
