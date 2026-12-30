/**
 * Funding headlines from news RSS. The LLM decides whether a headline is a
 * startup's own equity round and names the company; without an LLM, stricter
 * rules drop funds, public companies and descriptor-prefixed names.
 */
import { completeJson, type LlmDeps } from "./llm";
import { amountUsdFromText, roundFromAmount, roundTypeFromText, type RaiseRecord, type RoundType } from "./raises";
import { companyNameFromFundingTitle } from "../funding-discovery";

export type RssItem = { title: string; link: string; pubDate: string; description: string };

export function rssItems(xml: string): RssItem[] {
  return [...xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/g)].map((match) => {
    const field = (name: string) => (match[1].match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^<>]+>/g, " ").replace(/&amp;/g, "&")
      .replace(/&#8217;|&rsquo;/g, "'").replace(/&#8216;|&lsquo;/g, "'").replace(/\s+/g, " ").trim();
    return { title: field("title"), link: field("link"), pubDate: field("pubDate") || field("dc:date"), description: field("description").slice(0, 600) };
  });
}

export type NewsFeed = { name: string; url: string; region: "US" | "CA" | "US/CA"; stage: "early" | "late" | "all" };

/**
 * Free funding feeds, US and Canada, early and late stage. Overridable with
 * RADAR_NEWS_FEEDS (comma-separated URLs). Press-release and aggregator feeds
 * carry many non-raise items, which the rules prefilter drops before any LLM
 * call. URLs marked "verify live" were written without network access.
 */
export const NEWS_FEEDS: NewsFeed[] = [
  { name: "TechCrunch venture", url: "https://techcrunch.com/category/venture/feed/", region: "US/CA", stage: "all" },
  { name: "Crunchbase News", url: "https://news.crunchbase.com/feed/", region: "US/CA", stage: "all" },
  // verify live: GlobeNewswire subject code for funding rounds.
  { name: "GlobeNewswire funding rounds", url: "https://www.globenewswire.com/RssFeed/subjectcode/68-Funding%20Rounds/feedTitle/GlobeNewswire%20-%20Funding%20Rounds", region: "US/CA", stage: "all" },
  // verify live: PR Newswire venture capital list.
  { name: "PR Newswire venture capital", url: "https://www.prnewswire.com/rss/financial-services-latest-news/venture-capital-list.rss", region: "US/CA", stage: "all" },
  { name: "BetaKit", url: "https://betakit.com/feed/", region: "CA", stage: "all" },
  { name: "FinSMEs", url: "https://www.finsmes.com/feed", region: "US/CA", stage: "early" },
  { name: "AlleyWatch", url: "https://www.alleywatch.com/feed/", region: "US", stage: "all" },
];

/**
 * FinSMEs blocks datacenter IPs, so its RSS feed fails from GitHub Actions.
 * The paid page reader (Context.dev) can read its home page as Markdown. This
 * turns that list into feed items: "### [Title](https://www.finsmes.com/YYYY/MM/slug.html)",
 * then "[Country](category link) Month D, YYYY", then a one-line summary.
 */
export function finsmesItemsFromMarkdown(markdown: string): RssItem[] {
  const items: RssItem[] = [];
  const seen = new Set<string>();
  const pattern = /^###\s+\[([^\]]+)\]\((https:\/\/www\.finsmes\.com\/\d{4}\/\d{2}\/[^\s)]+\.html)[^)]*\)\s*\n+([\s\S]*?)(?=\n###\s|(?![\s\S]))/gm;
  for (const match of markdown.matchAll(pattern)) {
    const [, title, link, rest] = match;
    if (seen.has(link)) continue;
    seen.add(link);
    const country = rest.match(/\[([^\]]+)\]\(https:\/\/www\.finsmes\.com\/category\/[^)]+\)/)?.[1] || "";
    const date = rest.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}\b/)?.[0] || "";
    const summary = rest.split("\n").map((line) => line.trim())
      .find((line) => line && !line.startsWith("[") && !line.startsWith("#") && !/^\w+ \d{1,2}, \d{4}$/.test(line)) || "";
    items.push({
      title: title.replace(/\s+/g, " ").trim(),
      link,
      pubDate: date ? new Date(`${date} UTC`).toUTCString() : "",
      description: `${country ? `${country}. ` : ""}${summary}`.slice(0, 600),
    });
  }
  return items;
}

export function newsFeedsFromEnv(value: string | undefined): NewsFeed[] {
  const urls = (value || "").split(",").map((item) => item.trim()).filter((item) => /^https:\/\//.test(item));
  if (!urls.length) return NEWS_FEEDS;
  return urls.map((url) => NEWS_FEEDS.find((feed) => feed.url === url) || { name: new URL(url).host, url, region: "US/CA" as const, stage: "all" as const });
}

const RAISE_WORD = /\b(rais(?:e|es|ed|ing)|funding|fundraise|series\s*[a-k]|pre[-\s]?seed|seed|rounds?|closes|secures|lands|bags|snags|backed|investment)\b/i;
const ROUND_WORD = /\b(pre[-\s]?seed|seed|series\s*[a-k]|round|growth equity|extension)\b/i;
const ANY_AMOUNT = /(?:US|C|CA|CAD|A)?\$\s?\d|[€£]\s?\d/i;

/**
 * Cheap rules gate before the LLM. The headline must talk about a raise AND
 * carry an amount or a round word, so press-release feeds full of product
 * news never reach the model.
 */
export function passesRaisePrefilter(item: Pick<RssItem, "title" | "description">) {
  if (!RAISE_WORD.test(item.title)) return false;
  return ANY_AMOUNT.test(item.title) || ROUND_WORD.test(item.title) || ANY_AMOUNT.test(item.description) && ROUND_WORD.test(item.description);
}

/** One story often appears in several feeds: keep the first by link or by normalized headline. */
export function dedupeItems<T extends Pick<RssItem, "title" | "link">>(items: T[], seen = new Set<string>()): T[] {
  const out: T[] = [];
  for (const item of items) {
    const keys = [item.link.replace(/[?#].*$/, "").replace(/\/+$/, ""), item.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()].filter(Boolean);
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    out.push(item);
  }
  return out;
}

const NOT_A_STARTUP_ROUND = /\b(fund (i|ii|iii|iv|v|vi|[0-9])|new fund|files? to raise|venture fund|vehicle|limited partners|lps?\b|ipo filing|acquir|acquisition|merger|buyback|debt facility|credit facility|layoffs?)\b/i;
const DESCRIPTOR_PREFIX = /^(?:(?:ai|fintech|defense|climate|healthtech|biotech|robotics|crypto|stealth|rollup|legal|insurtech|proptech|edtech|b2b|saas|london|nyc|sf|toronto|[a-z]+-based)\s+)*(?:startup|company|unicorn|platform|maker|developer|provider)\s+/i;

export function companyFromHeadlineRules(title: string) {
  if (NOT_A_STARTUP_ROUND.test(title)) return null;
  // Daily roundup bylines: "NYC Daily Funding Report: Acme Raises $5M Seed".
  const name = companyNameFromFundingTitle(title.replace(/^.{0,40}?funding (?:report|roundup|news)\s*[:\u2013\u2014-]\s*/i, ""));
  if (!name) return null;
  const stripped = name.replace(DESCRIPTOR_PREFIX, "").trim();
  if (!stripped || /\b(files|to|ventures|capital|partners|price)$/i.test(stripped)) return null;
  if (stripped.split(/\s+/).length > 4) return null;
  return stripped;
}

type Verdict = { isStartupRound: boolean; company: string | null; round: RoundType | null; amountUsd: number | null; country: string | null };

/** Late-stage labels on small rounds are model guesses: fall back to size. */
export function saneRound(round: RoundType, amountUsd: number | null): { round: RoundType; inferred: boolean } {
  if ((round === "growth" || round === "series_d_plus") && amountUsd && amountUsd < 40_000_000) return { round: roundFromAmount(amountUsd), inferred: true };
  return { round, inferred: false };
}

const ROUND_VALUES = new Set(["pre_seed", "seed", "series_a", "series_b", "series_c", "series_d_plus", "growth", "unknown"]);

const CAD_TO_USD = 0.72;

export async function headlineToRaise(item: RssItem, feedUrl: string, llm: LlmDeps, now: Date): Promise<{ raise: RaiseRecord | null; via: "llm" | "rules"; outside?: string; prefiltered?: boolean; unanswered?: boolean }> {
  const text = `${item.title}. ${item.description}`;
  if (!/^https:\/\//.test(item.link)) return { raise: null, via: "rules", prefiltered: true };
  if (!passesRaisePrefilter(item)) return { raise: null, via: "rules", prefiltered: true };
  const cad = /\b(C\$|CA\$|CAD)/.test(item.title) || /\bC\$\s?\d/.test(text);
  const toUsd = (amount: number | null) => (amount && cad ? Math.round(amount * CAD_TO_USD) : amount);
  const verdict = await completeJson<Verdict>({
    task: "news_raise_v3",
    system: "Decide if this headline announces a private startup's own equity funding round (not a VC fund raising money, not a public company, not an acquisition or debt, not a roundup of several deals). Give the startup's bare name without descriptors. round = the stated round label, or unknown if none is stated (do not guess growth). country = ISO 3166 alpha-2 of the startup's HQ if stated or well known, else null.",
    user: JSON.stringify({
      schema: '{"is_startup_round":true,"company":"name or null","round":"pre_seed|seed|series_a|series_b|series_c|series_d_plus|growth|unknown","amount_usd":0,"country":"US|null"}',
      headline: item.title, summary: item.description.slice(0, 400),
    }),
    maxTokens: 120,
    validate: (value) => {
      const item = value as Record<string, unknown>;
      if (typeof item?.is_startup_round !== "boolean") return null;
      const amount = Number(item.amount_usd);
      return {
        isStartupRound: item.is_startup_round,
        company: typeof item.company === "string" && item.company.trim() ? item.company.trim() : null,
        round: ROUND_VALUES.has(String(item.round)) ? item.round as RoundType : null,
        amountUsd: Number.isFinite(amount) && amount > 0 ? Math.round(amount) : null,
        country: typeof item.country === "string" && /^[A-Za-z]{2}$/.test(item.country) ? item.country.toUpperCase() : null,
      };
    },
  }, llm);
  const published = Date.parse(item.pubDate);
  const base = {
    roundInferred: false,
    announcedOn: (Number.isFinite(published) ? new Date(published) : now).toISOString().slice(0, 10),
    sourceKind: "news" as const, sourceUrl: feedUrl, evidenceUrl: item.link, investors: [],
    industry: null, region: null, country: null, companyDomain: null,
  };
  if (verdict.value) {
    if (!verdict.value.isStartupRound || !verdict.value.company) return { raise: null, via: "llm" };
    if (verdict.value.country && !/^(US|CA)$/.test(verdict.value.country)) return { raise: null, via: "llm", outside: verdict.value.country };
    const amountUsd = toUsd(amountUsdFromText(text)) ?? verdict.value.amountUsd;
    const stated = verdict.value.round && verdict.value.round !== "unknown" ? verdict.value.round : roundTypeFromText(text);
    const round = saneRound(stated, amountUsd);
    return { via: "llm", raise: { ...base, companyName: verdict.value.company, roundType: round.round, roundInferred: round.inferred,
      country: verdict.value.country as "US" | "CA" | null, amountUsd, confidence: 70 } };
  }
  const amount = toUsd(amountUsdFromText(text));
  const company = companyFromHeadlineRules(item.title);
  // The AI was asked and gave no answer (no money left, or a fault): the caller asks again later.
  const unanswered = Boolean(llm.config);
  if (!amount || !company) return { raise: null, via: "rules", unanswered };
  return { via: "rules", unanswered, raise: { ...base, companyName: company, roundType: roundTypeFromText(text), amountUsd: amount, confidence: 50 } };
}
