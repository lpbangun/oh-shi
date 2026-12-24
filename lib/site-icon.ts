/** Company logos: the address that pages use, and the reading of icon links from a company's own page. */

/** Our own address for a logo. app/logo answers it, or gives 404 so that the page shows a letter. */
export const logoUrl = (domain: string) => `/logo/${encodeURIComponent(domain)}`;

/** A plain public host name: no port, no path, no IP address. */
export const isPublicHost = (value: string) =>
  value.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(value) && !/\.(?:local|internal|localhost|test|example)$/.test(value);

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((value) => value !== undefined)?.replace(/&amp;/g, "&") ?? "";

/** The icons that a page names, best first, then the two places where browsers look without a link. */
export function iconCandidates(html: string, pageUrl: string): string[] {
  const found: Array<{ url: string; score: number }> = [];
  for (const [tag] of html.slice(0, 300_000).matchAll(/<link\b[^>]*>/gi)) {
    const rel = attribute(tag, "rel").toLowerCase(), href = attribute(tag, "href");
    if (!href || !/\bicon\b|apple-touch-icon/.test(rel) || /mask-icon/.test(rel)) continue;
    let url: URL;
    try { url = new URL(href, pageUrl); } catch { continue; }
    if (url.protocol !== "https:") continue;
    const size = Math.max(0, ...[...attribute(tag, "sizes").matchAll(/(\d+)x\d+/gi)].map(([, width]) => Number(width)));
    const svg = /\.svg(?:$|\?)/i.test(url.pathname) || attribute(tag, "type").includes("svg");
    found.push({ url: url.href, score: rel.includes("apple") ? 180 : svg ? 170 : Math.min(size, 160) || 20 });
  }
  const usual = ["/apple-touch-icon.png", "/favicon.ico"].map((path) => new URL(path, pageUrl).href);
  return [...new Set([...found.sort((a, b) => b.score - a.score).map(({ url }) => url), ...usual])].slice(0, 5);
}
