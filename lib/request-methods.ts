/**
 * Pages only read. Addresses under /api/ take POST too, with JSON or with the
 * plain form of /removal. The site has no server actions and no file uploads,
 * so the Worker refuses their requests before the page code sees them.
 */
const READS = new Set(["GET", "HEAD", "OPTIONS"]);
const ACTION_HEADERS = ["next-action", "x-rsc-action"];

/** The answer for a request that no part of the site uses, or null when the request may go on. */
export function refuseMethod(request: Request): Response | null {
  const refuse = (status: number, text: string, more: Record<string, string> = {}) =>
    new Response(request.method === "HEAD" ? null : text, { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8", ...more } });
  if (ACTION_HEADERS.some((name) => request.headers.has(name))) return refuse(400, "This request is not supported.");
  if (READS.has(request.method)) return null;
  if (!new URL(request.url).pathname.startsWith("/api/")) return refuse(405, "This address can only be read.", { Allow: "GET, HEAD" });
  if (/multipart\//i.test(request.headers.get("content-type") || "")) return refuse(415, "Send JSON or a plain form.");
  return null;
}
