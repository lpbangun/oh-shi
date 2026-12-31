import { env } from "cloudflare:workers";
import { shotResponse } from "@/lib/home/site-shots";

export const dynamic = "force-dynamic";

/** The picture of a company's home page, from the database. ?small=1 gives the 720 pixels wide one. */
export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const domain = decodeURIComponent((await params).file).toLowerCase().replace(/\.webp$/, "");
  const small = new URL(request.url).searchParams.get("small") === "1";
  return shotResponse(env.DB, domain, small);
}
