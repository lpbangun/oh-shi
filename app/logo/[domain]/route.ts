import { env } from "cloudflare:workers";
import { readAtMost } from "@/lib/read-at-most";
import { iconCandidates, isPublicHost } from "@/lib/site-icon";

export const dynamic = "force-dynamic";

const MONTH = 30 * 86_400, DAY = 86_400, HOUR = 3_600, MAX_BYTES = 300_000, MAX_PAGE = 3_000_000;
type Icon = { bytes: ArrayBuffer; type: string };

/** Cloudflare keeps each answer, so one company costs about one outside call a month. */
const get = (url: string, accept: string) => fetch(url, {
  headers: { Accept: accept, "User-Agent": "Mozilla/5.0 (compatible; OH-SHI/1.0)" }, signal: AbortSignal.timeout(5_000),
  cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": MONTH, "300-599": DAY } },
} as RequestInit).catch(() => null);

async function image(url: string): Promise<Icon | null> {
  const response = await get(url, "image/*");
  const type = response?.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
  if (!response?.ok || !type.startsWith("image/")) return null;
  const bytes = await readAtMost(response, MAX_BYTES).catch(() => null);
  return bytes && bytes.byteLength > 60 ? { bytes, type } : null;
}

/** The free icon service of Google. It gives 404 when it knows no icon. */
const fromService = (host: string) =>
  image(`https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encodeURIComponent(`https://${host}`)}&size=128`);

/** Only for companies that we show, so that this address cannot open other sites or use up the icon service. */
const isKnown = async (domain: string) => Boolean(await env.DB.prepare(`SELECT 1 AS yes WHERE EXISTS (SELECT 1 FROM companies WHERE domain = ?1)
  OR EXISTS (SELECT 1 FROM raises WHERE company_domain = ?1) OR EXISTS (SELECT 1 FROM hiring_statements WHERE company_domain = ?1)`).bind(domain).first());

/** The icons on the company's own home page. */
async function fromSite(domain: string): Promise<Icon | null> {
  const page = await get(`https://${domain}/`, "text/html");
  const html = page?.ok ? new TextDecoder().decode(await readAtMost(page, MAX_PAGE).catch(() => null) || undefined) : "";
  for (const url of iconCandidates(html, page?.url || `https://${domain}/`)) {
    const icon = isPublicHost(new URL(url).hostname) ? await image(url) : null;
    if (icon) return icon;
  }
  return null;
}

export async function GET(_request: Request, { params }: { params: Promise<{ domain: string }> }) {
  const domain = decodeURIComponent((await params).domain).toLowerCase();
  // A database that does not answer is no proof that we do not know the company.
  const known = isPublicHost(domain) && await isKnown(domain).catch(() => null);
  if (known === null) return new Response(null, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "10" } });
  const icon = known
    ? await fromService(domain) || (domain.startsWith("www.") ? null : await fromService(`www.${domain}`)) || await fromSite(domain)
    : null;
  if (!icon) return new Response(null, { status: 404, headers: { "Cache-Control": `public, max-age=${HOUR}` } });
  return new Response(icon.bytes, { headers: {
    "Content-Type": icon.type, "Cache-Control": `public, max-age=${MONTH}`, "X-Content-Type-Options": "nosniff",
    // An SVG that someone opens on its own must not run code here.
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  } });
}
