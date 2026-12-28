import { env } from "cloudflare:workers";
import { readShot, readSmallShot } from "@/lib/home/site-shots";

export const dynamic = "force-dynamic";

/** The picture of a company's home page, from the database. ?small=1 gives the 720 pixels wide one. */
export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const domain = decodeURIComponent((await params).file).toLowerCase().replace(/\.webp$/, "");
  const small = new URL(request.url).searchParams.get("small") === "1";
  const shot = await (small ? readSmallShot(env.DB, domain) : readShot(env.DB, domain)).catch(() => null);
  // The large picture stands in for a small one for a short time only.
  const age = shot && "whole" in shot && shot.whole ? 3_600 : 604_800;
  if (!shot) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
  return new Response(Uint8Array.from(atob(shot.image), (char) => char.charCodeAt(0)), {
    headers: { "Content-Type": shot.type, "Cache-Control": `public, max-age=${age}`, "X-Content-Type-Options": "nosniff" },
  });
}
