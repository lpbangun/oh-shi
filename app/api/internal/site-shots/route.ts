import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { missingSmall, saveShot, saveSmallShot, validateShot, wantedShots } from "@/lib/home/site-shots";
import { ensurePeopleSchema } from "@/lib/people/store";
import { ensureRadarSchema } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const refused = (request: Request) => (!env.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`
  ? Response.json({ error: "Unauthorized." }, { status: 401, headers }) : null);

/** The companies that need a picture, or with ?small=1 the ones that need the small form of it (ingest token required). */
export async function GET(request: Request) {
  const no = refused(request);
  if (no) return no;
  const params = new URL(request.url).searchParams;
  const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || 40));
  await ensureDatabase();
  if (params.get("small") === "1") return Response.json({ domains: await missingSmall(env.DB, limit) }, { headers });
  await ensureRadarSchema(env.DB);
  await ensurePeopleSchema(env.DB);
  return Response.json({ domains: await wantedShots(env.DB, limit) }, { headers });
}

/** One picture: {"domain", "type": "image/webp", "image": base64, "takenAt"}. "image": null records a site that gave none. With ?small=1, only the small form of a picture that we have. */
export async function POST(request: Request) {
  const no = refused(request);
  if (no) return no;
  const shot = validateShot(await request.json().catch(() => null));
  if (typeof shot === "string") return Response.json({ error: `Bad field: ${shot}` }, { status: 400, headers });
  if (new URL(request.url).searchParams.get("small") === "1") {
    if (!shot.image) return Response.json({ error: "Bad field: image" }, { status: 400, headers });
    await saveSmallShot(env.DB, shot.domain, shot.image);
  } else await saveShot(env.DB, shot);
  return Response.json({ saved: shot.domain }, { headers });
}
