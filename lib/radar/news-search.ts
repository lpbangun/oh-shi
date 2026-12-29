/**
 * Funding news by search, not by feed. Feeds only show the last ~20 items and
 * some sites (FinSMEs, GlobeNewswire) block our servers; a news search index
 * reads those sites for us and can be asked about any date range, which is
 * also how the 90-day backfill works.
 *
 * Provider order (cheapest first, each one a fallback for the one before):
 * 1. TinyFish with our own key (TINYFISH_API_KEY): free, 30/min, 500/h, date ranges.
 * 2. Treg `treg.web.search.news:free`: 30 free calls a day.
 * 3. Treg `crawl4ai.google.serp.news`: $0.00014, Google News, no date range.
 * 4. Treg `tinyfish.web.search.news`: $0.00099, date ranges (backfill without a key).
 */
import type { RssItem } from "./news";
import { tregCall, TregBudgetExceeded, type TregDeps } from "./treg";

export type NewsHit = { title: string; url: string; snippet: string; date: string | null; publisher: string };
export type NewsWindow = { after?: string; before?: string };
export type SearchProvider = "tinyfish" | "treg-free" | "google-news" | "treg-tinyfish";
export type NewsSearchDeps = {
  tinyfishKey: string | null;
  treg: TregDeps | null;
  fetcher?: typeof fetch;
  now: Date;
};
export type NewsSearchResult = { hits: NewsHit[]; provider: SearchProvider | null; errors: string[] };

/** Regular runs: round words that early-stage announcements use. */
export const NEWS_QUERIES = [
  "raises seed round",
  "raises pre-seed",
  "raises Series A",
  "raises Series B",
  "startup raises million funding",
  "secures seed funding startup",
  "closes Series A funding",
  "Canadian startup raises",
];

/** Sites that publish many small rounds; searched by domain because their feeds block us. */
export const NEWS_DOMAINS = ["finsmes.com", "betakit.com", "alleywatch.com", "techcrunch.com", "geekwire.com", "businesswire.com", "prnewswire.com", "globenewswire.com"];

const DAY = 86_400_000;

/** "4 days ago", "2 hours ago", "Oct 5, 2026" or ISO: an ISO date, or null. */
export function normalizeHitDate(value: unknown, now: Date): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const relative = text.match(/^(\d+)\s+(minute|hour|day|week)s?\s+ago$/i);
  if (relative) {
    const unit = { minute: 60_000, hour: 3_600_000, day: DAY, week: 7 * DAY }[relative[2].toLowerCase() as "minute"];
    return new Date(now.getTime() - Number(relative[1]) * unit).toISOString();
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function rowsToHits(rows: unknown, now: Date): NewsHit[] {
  if (!Array.isArray(rows)) return [];
  const hits: NewsHit[] = [];
  for (const row of rows as Array<Record<string, unknown>>) {
    const url = String(row.url || row.link || "");
    const title = String(row.title || "").replace(/\s+/g, " ").trim();
    if (!/^https:\/\//.test(url) || !title) continue;
    hits.push({
      title, url,
      snippet: String(row.snippet || row.summary || row.description || "").replace(/<[^<>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600),
      date: normalizeHitDate(row.date ?? row.published ?? row.published_date, now),
      publisher: String(row.publisher || row.source || row.site_name || ""),
    });
  }
  return hits;
}

/** TinyFish direct and Treg TinyFish: {results: [...]}. */
export function parseTinyfishSearch(payload: unknown, now: Date) {
  return rowsToHits((payload as { results?: unknown })?.results, now);
}

/** Treg routed: {output: {results}}. crawl4ai Google News: {rows} or {data: {rows}}. */
export function parseRoutedNews(payload: unknown, now: Date) {
  const value = payload as { output?: { results?: unknown }; rows?: unknown; data?: { rows?: unknown }; results?: unknown };
  return rowsToHits(value?.output?.results ?? value?.rows ?? value?.data?.rows ?? value?.results, now);
}

export function hitToRssItem(hit: NewsHit): RssItem {
  return { title: hit.title, link: hit.url, pubDate: hit.date || "", description: hit.snippet };
}

/**
 * Many wire snippets link the company itself: "**[Artly](https://www.artly.ai/)**, a
 * Seattle-based ...". Returns that domain when the link text matches the name.
 */
export function domainFromSnippet(snippet: string, companyName: string): string | null {
  const want = companyName.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (want.length < 2) return null;
  for (const match of snippet.matchAll(/\[([^\]]{1,80})\]\((https?:\/\/[^)\s]+)\)/g)) {
    const text = match[1].toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!text || !(text.includes(want) || want.includes(text))) continue;
    try {
      const host = new URL(match[2]).hostname.replace(/^www\./, "").toLowerCase();
      if (/(finsmes|betakit|techcrunch|alleywatch|linkedin|twitter|x\.com|crunchbase|prnewswire|businesswire|globenewswire)\./.test(host)) continue;
      return host;
    } catch { /* not a URL */ }
  }
  return null;
}

/** Headline dates out of range (relative dates, re-indexed old stories) are dropped. */
export function inWindow(hit: NewsHit, window: NewsWindow, slackDays = 2) {
  if (!hit.date) return true;
  const at = Date.parse(hit.date);
  if (window.after && at < Date.parse(`${window.after}T00:00:00Z`) - slackDays * DAY) return false;
  if (window.before && at > Date.parse(`${window.before}T23:59:59Z`) + slackDays * DAY) return false;
  return true;
}

function errorText(error: unknown) {
  return (error as Error)?.message?.slice(0, 160) || String(error);
}

/**
 * One search, falling back down the provider list. A provider that is out of
 * allowance (429/402/refusal) is skipped for the rest of the run via `blocked`.
 */
export async function searchNews(
  query: string,
  window: NewsWindow,
  deps: NewsSearchDeps,
  options: { page?: number; includeDomains?: string[]; needDates?: boolean; blocked?: Set<SearchProvider> } = {},
): Promise<NewsSearchResult> {
  const fetcher = deps.fetcher || fetch;
  const blocked = options.blocked || new Set<SearchProvider>();
  const errors: string[] = [];
  const dated = Boolean(window.after || window.before);
  const done = (hits: NewsHit[], provider: SearchProvider): NewsSearchResult => ({ hits: hits.filter((hit) => inWindow(hit, window)), provider, errors });

  if (deps.tinyfishKey && !blocked.has("tinyfish")) {
    const url = new URL("https://api.search.tinyfish.ai");
    url.searchParams.set("query", query);
    url.searchParams.set("domain_type", "news");
    url.searchParams.set("language", "en");
    if (window.after) url.searchParams.set("after_date", window.after);
    if (window.before) url.searchParams.set("before_date", window.before);
    if (options.page) url.searchParams.set("page", String(options.page));
    if (options.includeDomains?.length) url.searchParams.set("include_domains", options.includeDomains.join(","));
    try {
      const response = await fetcher(url, { headers: { "X-API-Key": deps.tinyfishKey, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
      if (response.ok) return done(parseTinyfishSearch(await response.json(), deps.now), "tinyfish");
      try { await response.body?.cancel(); } catch { /* released */ }
      errors.push(`tinyfish http_${response.status}`);
      // Out of allowance or a bad key: stop using it this run. 5xx: try the next provider now.
      if ([401, 402, 403, 429].includes(response.status)) blocked.add("tinyfish");
    } catch (error) {
      errors.push(`tinyfish ${errorText(error)}`);
    }
  }
  if (!deps.treg) return { hits: [], provider: null, errors: [...errors, "no TREG_TOKEN for fallbacks"] };

  // Free allowance and Google News take no date range or page: only for "recent" searches.
  if (!dated && !options.page && !options.includeDomains?.length) {
    for (const [provider, endpoint, request] of [
      ["treg-free", "treg.web.search.news:free", { method: "GET", query: { q: query, limit: 20 } }],
      ["google-news", "crawl4ai.google.serp.news", { method: "POST", body: { query, country: "US", lang: "en-US", limit: 50 } }],
    ] as const) {
      if (blocked.has(provider)) continue;
      try {
        const { data } = await tregCall(endpoint, request, deps.treg);
        return done(parseRoutedNews(data, deps.now), provider);
      } catch (error) {
        errors.push(`${provider} ${errorText(error)}`);
        if (error instanceof TregBudgetExceeded) return { hits: [], provider: null, errors };
        if (provider === "treg-free") blocked.add(provider); // allowance used up for today
      }
    }
  }
  if (blocked.has("treg-tinyfish")) return { hits: [], provider: null, errors };
  try {
    const { data } = await tregCall("tinyfish.web.search.news", {
      method: "GET",
      query: {
        query, domain_type: "news", language: "en",
        after_date: window.after, before_date: window.before, page: options.page || undefined,
        include_domains: options.includeDomains?.length ? options.includeDomains.join(",") : undefined,
      },
    }, deps.treg);
    return done(parseTinyfishSearch(data, deps.now), "treg-tinyfish");
  } catch (error) {
    errors.push(`treg-tinyfish ${errorText(error)}`);
    if (error instanceof TregBudgetExceeded) blocked.add("treg-tinyfish");
    return { hits: [], provider: null, errors };
  }
}

/** Day-by-day windows, oldest first, for the backfill. */
export function dayWindows(days: number, now: Date, stepDays = 1): NewsWindow[] {
  const windows: NewsWindow[] = [];
  for (let back = days; back > 0; back -= stepDays) {
    const after = new Date(now.getTime() - back * DAY).toISOString().slice(0, 10);
    const before = new Date(now.getTime() - Math.max(0, back - stepDays + 1) * DAY).toISOString().slice(0, 10);
    windows.push({ after, before });
  }
  return windows;
}
