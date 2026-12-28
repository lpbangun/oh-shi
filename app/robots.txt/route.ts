import { siteOrigin } from "@/lib/connect-agent";

export const dynamic = "force-dynamic";

/** A route and not a file, because the sitemap line needs the full address of the site. */
export function GET(request: Request) {
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin(request.url)}/sitemap.xml\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
