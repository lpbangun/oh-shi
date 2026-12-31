import { oldSearchTarget } from "./old-search";

/**
 * What Cloudflare may store in front of the Worker ("cache" in vite.config.ts).
 * A stored answer costs no database work and no CPU time. Without it, about 8
 * visitors at the same time overloaded the database (load test, 28 Dec 2026).
 *
 * The store reads `Cloudflare-CDN-Cache-Control` first and removes it from the
 * answer. An answer with no cache header at all would be stored for 2 hours, so
 * every answer of the Worker gets a header here.
 *
 * The key of a stored answer is the path and the query, not the host name.
 */
const FOR_THE_STORE = "Cloudflare-CDN-Cache-Control";

/** Used as it is for 10 minutes. For 5 more, the old copy is sent while a new one is made. */
const PAGE = "max-age=600, stale-while-revalidate=300, stale-if-error=3600";
/**
 * The main pages send the old copy for 1 hour more, so a visitor does not wait for the slow queries.
 * A removal empties the store at once (removesPerson). /privacy names these times: change them together.
 */
const MAIN_PAGE = "max-age=600, stale-while-revalidate=3600, stale-if-error=3600";
const MAIN_PAGES = /^\/(?:postings|companies|raises|connect|how-it-works|about|privacy|terms)?(?:\.rsc)?$/;
const PAGES = /^\/(?:postings|companies|raises|connect|how-it-works|about|privacy|terms|company\/[^/]+|job\/[^/]+)?(?:\.rsc)?$/;

/**
 * The scheduled jobs and the alarm read these directly after a write, so they must be new each time.
 * The same for a search with exclude_companies: we promise not to store that list.
 */
const ALWAYS_NEW = /^\/api\/v1\/(?:coverage|pipeline(?!\/selftest$))(?:\/|$)/;

/** These addresses take no words. */
const TAKES_NO_WORDS = /^\/(?:(?:connect|how-it-works|about|privacy|terms|skill\.md|llms\.txt|robots\.txt|sitemap\.xml|agent-policy\.json)?|(?:exports|home-lists|logo|company|job)\/.*|api\/v1\/(?:coverage|pipeline\/selftest))$/;
/** These read some words and pass over all others. The other addresses refuse a word that they do not know. */
const TAKES_ONLY: Array<[RegExp, Set<string>]> = [
  [/^\/postings$/, "q family role_family location company sector country posted new stage min_pay max_pay my_years unstated status remote pay kind sort"],
  [/^\/companies$/, "q sector stage hiring sort dir page"],
  [/^\/raises$/, "q days stage jobs quiet offset round_from round_to named"],
  [/^\/api\/v1\/dashboard\/postings$/, "q role_family location company sector country posted stage min_pay max_pay my_years unstated status remote pay kind sort days limit page"],
  [/^\/api\/v1\/raises$/, "days limit offset quiet round_from round_to named stage"],
  [/^\/api\/v1\/trackers$/, "company view limit offset"],
  [/^\/api\/v1\/boards$/, "company"],
  [/^\/api\/v1\/(?:companies|jobs)(?:\/.+)$|^\/api\/v1\/companies$/, ""],
  [/^\/site-shots\//, "small"],
].map(([path, names]) => [path as RegExp, new Set((names as string).split(" "))]);
/** What a link from a newsletter or another site adds to an address. It asks for nothing. */
export const LINK_MARK = /^(?:utm_.*|ref|gclid|fbclid)$/;

/** The address without words that change nothing in the answer, so that the store finds the copy it has. */
export function cleanAddress(url: URL): URL {
  if (oldSearchTarget(url)) return url;
  const clean = new URL(url);
  // The data of a page (.rsc) takes the words of its page. vinext adds `_rsc` to it, and checks it.
  const isPageData = url.pathname.endsWith(".rsc");
  const path = isPageData ? url.pathname.replace(/\.rsc$/, "") || "/" : url.pathname;
  const taken = TAKES_NO_WORDS.test(path) ? new Set<string>() : TAKES_ONLY.find(([wanted]) => wanted.test(path))?.[1];
  for (const name of new Set(url.searchParams.keys())) {
    if (name === "_rsc" ? !isPageData : LINK_MARK.test(name) || (taken && !taken.has(name))) clean.searchParams.delete(name);
  }
  return clean;
}

export const isStoredPage = (method: string, path: string) => (method === "GET" || method === "HEAD") && PAGES.test(path);

/** True when this answer took a person off the site, or can have. Then the stored pages must go too. */
export function removesPerson(method: string, path: string, response: Response) {
  if (method !== "POST") return false;
  // Only a request that hid somebody: a robot that sends the form must not empty the store each time.
  if (path === "/api/removal") return /[?&]result=hidden\b/.test(response.headers.get("Location") || "");
  return response.ok && (path === "/api/internal/people" || path === "/api/internal/removals");
}

export function withStoreRules(method: string, { pathname: path, searchParams }: URL, response: Response, databaseFailed: boolean): Response {
  const headers = new Headers(response.headers);
  let status = response.status;
  const said = headers.get("Cache-Control") || "";
  const seconds = Number((/s-maxage=(\d+)/.exec(said) || /^public\b.*max-age=(\d+)/.exec(said))?.[1] || 0);
  if (method === "GET" && status === 400 && !databaseFailed && path.startsWith("/api/v1/") && !searchParams.has("exclude_companies")) {
    // A wrong question stays wrong. Some are found only after a search, so the refusal is stored too.
    headers.set("Cache-Control", "no-store");
    headers.set(FOR_THE_STORE, "max-age=300");
  } else if (databaseFailed || path.startsWith("/api/internal/") || (!headers.has("Cache-Control") && !(isStoredPage(method, path) && status === 200))) {
    headers.set("Cache-Control", "no-store");
    // With an error status, the store keeps its last good copy and sends that one.
    // The browser reads .rsc parts by script and shows them only with status 200.
    if (databaseFailed && (status === 200 || status === 500) && !path.endsWith(".rsc")) {
      status = 503;
      headers.set("Retry-After", "10");
    }
  } else if (ALWAYS_NEW.test(path) || searchParams.has("exclude_companies")) {
    headers.set(FOR_THE_STORE, "no-store");
  } else if (isStoredPage(method, path) && status === 200) {
    headers.set("Cache-Control", "public, max-age=0, must-revalidate");
    headers.set(FOR_THE_STORE, MAIN_PAGES.test(path) ? MAIN_PAGE : PAGE);
    // Page data has its own address (.rsc), so no header changes what an address gives.
    headers.set("Vary", "Accept-Encoding");
  } else if (seconds && status === 200) {
    headers.set(FOR_THE_STORE, `max-age=${seconds}, stale-while-revalidate=${Math.min(seconds, 3600)}, stale-if-error=3600`);
  }
  return new Response(response.body, { status, statusText: status === response.status ? response.statusText : "", headers });
}
