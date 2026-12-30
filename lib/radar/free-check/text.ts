/** Small HTML helpers shared by the free checks. No DOM: works on fetched strings. */

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " ", "&#8217;": "'", "&rsquo;": "'" };

export function decodeEntities(value: string) {
  return value
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|rsquo|#39|#8217);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/&#(?:(\d{2,5})|x([0-9a-f]{2,5}));/gi, (_, code, hex) => String.fromCodePoint(Math.min(code ? Number(code) : parseInt(hex, 16), 0x10ffff)));
}

export function htmlToText(html: string) {
  return decodeEntities(html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^<>]+>/g, " "))
    .replace(/\s+/g, " ").trim();
}

export function pageTitle(html: string) {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? decodeEntities(match[1]).replace(/\s+/g, " ").trim() : "";
}

export function registrableHost(url: string) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const parts = host.split(".");
    return parts.length > 2 && !/^(co|com|org|net)$/.test(parts[parts.length - 2]) ? parts.slice(-2).join(".") : parts.length > 2 ? parts.slice(-3).join(".") : host;
  } catch {
    return "";
  }
}
