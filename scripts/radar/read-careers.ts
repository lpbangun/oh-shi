import { openRolesLinks, rolesFromCareersPage, samePageText, type PageRole } from "../../lib/careers-page-roles";
import { registrableDomain } from "../../lib/domain-registry";
import { pickCareersLink } from "../../lib/headless-detect";
import { isNotReadHost } from "../../lib/not-read-hosts";
import type { RobotsGuardedDriver } from "../../lib/radar/free-check/driver";
import { htmlToText } from "../../lib/radar/free-check/text";

export type CareersRead = { url: string | null; roles: PageRole[]; text: string; error: string | null; listLinks: string[] };

/** Opens the careers page of a company website in a browser and reads the roles on it. */
export async function readCareers(websiteUrl: string, driver: RobotsGuardedDriver): Promise<CareersRead> {
  const out: CareersRead = { url: null, roles: [], text: "", error: null, listLinks: [] };
  try {
    const home = await driver.get(websiteUrl);
    if (home.status >= 400) { out.error = `website HTTP ${home.status}`; return out; }
    const anchors = [...home.html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((match) => ({ href: match[1], text: htmlToText(match[2]) }));
    const linked = pickCareersLink(anchors, home.finalUrl);
    for (const url of [...new Set([linked, new URL("/careers", home.finalUrl).href, new URL("/jobs", home.finalUrl).href].filter((value): value is string => Boolean(value) && !isNotReadHost(new URL(value!).hostname)))]) {
      const page = await driver.get(url).catch((error: Error) => { out.error = error.message.slice(0, 120); return null; });
      if (!page) continue;
      if (page.status >= 400 || page.text.length < 80) continue;
      // Many sites answer an unknown address with their home page.
      if (samePageText(home.text, page.text)) continue;
      if (/\b(?:404|page not found|page (?:doesn|does no)t exist)\b/i.test(page.text.slice(0, 600))) continue;
      out.error = null;
      out.url = page.finalUrl;
      out.text = page.text;
      out.roles = rolesFromCareersPage(page.html, page.finalUrl);
      if (!out.roles.length) {
        out.listLinks = openRolesLinks(page.html, page.finalUrl);
        for (const link of out.listLinks) {
          if (registrableDomain(new URL(link).hostname) !== registrableDomain(new URL(page.finalUrl).hostname)) continue;
          const list = await driver.get(link).catch(() => null);
          const roles = list && list.status < 400 ? rolesFromCareersPage(list.html, list.finalUrl) : [];
          if (list && roles.length) { out.url = list.finalUrl; out.text = list.text; out.roles = roles; break; }
        }
      }
      break;
    }
  } catch (error) {
    out.error = (error as Error).message.slice(0, 120);
  }
  return out;
}
