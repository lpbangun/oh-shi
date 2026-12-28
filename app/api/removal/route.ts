import { env } from "cloudflare:workers";
import { askRemoval, validateRemoval, visitorMayAsk } from "@/lib/people/removals";

export const dynamic = "force-dynamic";
const MAX_BODY = 10_000;

/** The form on /removal. It works without scripts, so each answer is a redirect back to the page. */
export async function POST(request: Request) {
  const back = (result: string) => new Response(null, { status: 303, headers: { Location: `/removal?result=${result}#answer`, "Cache-Control": "no-store" } });
  const origin = request.headers.get("origin");
  const host = request.headers.get("host") || new URL(request.url).host;
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) return back("invalid");
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY) return back("invalid");
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY) return back("invalid");
  const form = new URLSearchParams(text);
  // People do not see this field; a robot fills it.
  if (form.get("website")) return back("received");
  const ask = validateRemoval({ kind: form.get("kind"), link: form.get("link"), note: form.get("note") ?? "" });
  if (typeof ask === "string") return back("invalid");
  if (!visitorMayAsk(request.headers.get("cf-connecting-ip") || "unknown")) return back("busy");
  try {
    const stored = await askRemoval(env.DB, ask);
    // removesPerson in lib/edge-cache.ts reads "result=hidden", and then empties the stored pages.
    return back(!stored ? "busy" : stored.status === "hidden" ? "hidden" : "received");
  } catch (error) {
    console.error("A removal request was not stored.", error);
    return back("failed");
  }
}
