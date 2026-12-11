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
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => {
    const field = (name: string) => (match[1].match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&")
      .replace(/&#8217;|&rsquo;/g, "'").replace(/&#8216;|&lsquo;/g, "'").replace(/\s+/g, " ").trim();
    return { title: field("title"), link: field("link"), pubDate: field("pubDate"), description: field("description").slice(0, 600) };
  });
}

const NOT_A_STARTUP_ROUND = /\b(fund (i|ii|iii|iv|v|vi|[0-9])|new fund|files? to raise|venture fund|vehicle|limited partners|lps?\b|ipo filing|acquir|acquisition|merger|buyback|debt facility|credit facility|layoffs?)\b/i;
const DESCRIPTOR_PREFIX = /^(?:(?:ai|fintech|defense|climate|healthtech|biotech|robotics|crypto|stealth|rollup|legal|insurtech|proptech|edtech|b2b|saas|london|nyc|sf|toronto|[a-z]+-based)\s+)*(?:startup|company|unicorn|platform|maker|developer|provider)\s+/i;

export function companyFromHeadlineRules(title: string) {
  if (NOT_A_STARTUP_ROUND.test(title)) return null;
  const name = companyNameFromFundingTitle(title);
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

export async function headlineToRaise(item: RssItem, feedUrl: string, llm: LlmDeps, now: Date): Promise<{ raise: RaiseRecord | null; via: "llm" | "rules"; outside?: string }> {
  const text = `${item.title}. ${item.description}`;
  if (!/^https:\/\//.test(item.link)) return { raise: null, via: "rules" };
  if (!/\b(raise|raises|raised|funding|round|seed|series|backed|valuation)\b/i.test(text)) return { raise: null, via: "rules" };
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
    const amountUsd = amountUsdFromText(text) ?? verdict.value.amountUsd;
    const stated = verdict.value.round && verdict.value.round !== "unknown" ? verdict.value.round : roundTypeFromText(text);
    const round = saneRound(stated, amountUsd);
    return { via: "llm", raise: { ...base, companyName: verdict.value.company, roundType: round.round, roundInferred: round.inferred,
      country: verdict.value.country as "US" | "CA" | null, amountUsd, confidence: 70 } };
  }
  const amount = amountUsdFromText(text);
  const company = companyFromHeadlineRules(item.title);
  if (!amount || !company) return { raise: null, via: "rules" };
  return { via: "rules", raise: { ...base, companyName: company, roundType: roundTypeFromText(text), amountUsd: amount, confidence: 50 } };
}
