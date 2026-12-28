import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { siteOrigin } from "@/lib/connect-agent";
import { sitemapXml } from "@/lib/page-meta";

export const dynamic = "force-dynamic";

const PAGES = ["/", "/postings", "/companies", "/raises", "/connect", "/how-it-works", "/privacy", "/terms", "/removal"];

/** The main pages, each company with open jobs, and each open job. */
export async function GET(request: Request) {
  await ensureDatabase();
  const [companies, jobs] = await env.DB.batch<{ path: string; changed: string | null }>([
    env.DB.prepare(`SELECT '/company/' || slug AS path, NULL AS changed FROM companies
      WHERE EXISTS (SELECT 1 FROM jobs WHERE jobs.company_id=companies.id AND jobs.status='verified_open') ORDER BY slug`),
    env.DB.prepare(`SELECT '/job/' || id AS path, COALESCE(source_updated_at, published_at, first_seen_at) AS changed
      FROM jobs WHERE status='verified_open' ORDER BY first_seen_at DESC, id`),
  ]);
  const pages = [...PAGES.map((path) => ({ path })), ...companies.results, ...jobs.results];
  return new Response(sitemapXml(siteOrigin(request.url), pages), {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600, s-maxage=3600" },
  });
}
