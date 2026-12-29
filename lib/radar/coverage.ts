/**
 * Raise recall check: news sites publish weekly "biggest funding rounds"
 * roundups. Pull the named deals out of each roundup, count how many the radar
 * already had, and hand the missed US/Canada deals back as raise candidates.
 */
import { completeJson, type LlmDeps } from "./llm";
import { normalizeCompanyName, type RoundType } from "./raises";

const ROUNDUP_TITLE = /biggest (funding|venture) rounds|top \d+ (funding|venture) rounds|funding roundup|week'?s \d+ biggest|biggest rounds of the week|raised this week/i;

export function isRoundup(title: string) {
  return ROUNDUP_TITLE.test(title);
}

export function articleText(html: string) {
  const body = html.match(/<article[\s\S]*?<\/article>/i)?.[0] || html;
  return body.replace(/<(script|style|nav|footer|header)[\s\S]*?<\/\1>/gi, " ").replace(/<[^<>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 14_000);
}

export type RoundupDeal = { company: string; amountUsd: number | null; round: RoundType | "unknown"; country: string | null; line: string };

const ROUNDS = new Set(["pre_seed", "seed", "series_a", "series_b", "series_c", "series_d_plus", "growth", "unknown"]);

export async function extractRoundupDeals(text: string, deps: LlmDeps): Promise<RoundupDeal[] | null> {
  const result = await completeJson<RoundupDeal[]>({
    task: "roundup_extract_v1",
    system: "Extract every startup equity funding round named in this article. Skip funds raised by VC firms, debt, IPOs and acquisitions. company = bare startup name. country = ISO 3166 alpha-2 of the startup's HQ if the article says or it is well known, else null. line = the article's short phrase about the deal.",
    user: JSON.stringify({ schema: '{"deals":[{"company":"","amount_usd":0,"round":"pre_seed|seed|series_a|series_b|series_c|series_d_plus|growth|unknown","country":"US|null","line":""}]}', article: text }),
    maxTokens: 2_500,
    validate: (value) => {
      const deals = (value as { deals?: unknown })?.deals;
      if (!Array.isArray(deals)) return null;
      return (deals as Array<Record<string, unknown>>).filter((deal) => typeof deal.company === "string" && deal.company.trim()).map((deal) => {
        const amount = Number(deal.amount_usd);
        return {
          company: String(deal.company).trim(),
          amountUsd: Number.isFinite(amount) && amount > 0 ? Math.round(amount) : null,
          round: (ROUNDS.has(String(deal.round)) ? deal.round : "unknown") as RoundType | "unknown",
          country: typeof deal.country === "string" && /^[A-Za-z]{2}$/.test(deal.country) ? deal.country.toUpperCase() : null,
          line: String(deal.line || "").slice(0, 200),
        };
      });
    },
  }, deps);
  return result.value;
}

/** Which roundup deals did the radar already have? Matches on normalized names. */
export function roundupCoverage(deals: RoundupDeal[], knownNames: string[]) {
  const known = knownNames.map(normalizeCompanyName).filter((key) => key.length >= 3);
  const matches = (name: string) => {
    const key = normalizeCompanyName(name);
    return key.length >= 3 && known.some((other) => other === key || (key.length >= 5 && other.length >= 5 && (other.includes(key) || key.includes(other))));
  };
  const inScope = deals.filter((deal) => !deal.country || deal.country === "US" || deal.country === "CA");
  const caught = inScope.filter((deal) => matches(deal.company));
  const missed = inScope.filter((deal) => !matches(deal.company));
  return { total: inScope.length, outside: deals.length - inScope.length, caught, missed };
}
