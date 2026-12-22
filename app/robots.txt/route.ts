export const dynamic = "force-dynamic";

/** A route and not a file, because the sitemap line needs the full address of the site. */
export function GET(request: Request) {
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${new URL("/sitemap.xml", request.url).href}\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
