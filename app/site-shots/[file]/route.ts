import { env } from "cloudflare:workers";
import { readShot } from "@/lib/home/site-shots";

export const dynamic = "force-dynamic";

/** The picture of a company's home page, from the database. */
export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const domain = decodeURIComponent((await params).file).toLowerCase().replace(/\.webp$/, "");
  const shot = await readShot(env.DB, domain).catch(() => null);
  if (!shot) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
  return new Response(Uint8Array.from(atob(shot.image), (char) => char.charCodeAt(0)), {
    headers: { "Content-Type": shot.type, "Cache-Control": "public, max-age=604800", "X-Content-Type-Options": "nosniff" },
  });
}
