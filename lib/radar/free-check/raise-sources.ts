/**
 * Free raise confirmation: SEC EDGAR Form D search, Google News RSS, then the
 * company's own site. Each source returns a verdict with a receipt URL; the
 * orchestrator takes the first confirmation, else a conflict, else not_found.
 */
import { eftsFormDUrl, parseFormD, primaryDocUrl, type FormDIndexEntry } from "../form-d";
import { readablePage } from "../../page-text";
import { rssItems } from "../news";
import type { ConfirmStatus, RoundType } from "../raises";
import type { PageDriver } from "./driver";
import { RobotsDisallowed } from "./driver";
import type { MethodKey } from "./ledger";
import { amountClose, compareMention, daysBetween, fundingMention, isShortOrCommonName, mentionsFunding, sameCompanyName, textNamesCompany } from "./match";
import { registrableHost } from "./text";

export type FreeRaise = {
  id: string; companyName: string; companyDomain: string | null; roundType: RoundType; roundInferred: boolean;
  amountUsd: number | null; announcedOn: string; sourceUrl: string; sourceKind: string; region: string | null;
};

export type SourceVerdict = {
  method: MethodKey;
  /** Did the source respond usably (hits or not)? Feeds the reliability ledger. */
  outcome: "answered" | "blocked" | "error";
  /** null: nothing found or not verifiable. */
  status: ConfirmStatus | null;
  by: "free:sec" | "free:news" | "free:site" | null;
  receipt: string | null;
  detail: string;
};

export type SourceDeps = {
  fetcher: typeof fetch;
  driver: PageDriver;
  secUserAgent: string | null;
  sleep: (ms: number) => Promise<void>;
};

const dayShift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const miss = (method: MethodKey, outcome: SourceVerdict["outcome"], detail: string): SourceVerdict => ({ method, outcome, status: null, by: null, receipt: null, detail });
const httpOutcome = (status: number): SourceVerdict["outcome"] => (status === 403 || status === 429 || status === 503 ? "blocked" : "error");

// ------------------------------------------------------------------- SEC EDGAR

export const SEC_WINDOW_DAYS = 60;

export function secSearchUrl(companyName: string, announcedOn: string) {
  const base = eftsFormDUrl(dayShift(announcedOn, -SEC_WINDOW_DAYS), dayShift(announcedOn, SEC_WINDOW_DAYS));
  return base.replace("search-index?", `search-index?q=${encodeURIComponent(`"${companyName}"`)}&`);
}

type EftsHit = { entry: FormDIndexEntry; states: string[] };

export function parseEftsHits(payload: unknown): EftsHit[] {
  const hits = (payload as { hits?: { hits?: Array<{ _id?: string; _source?: Record<string, unknown> }> } })?.hits?.hits || [];
  const out: EftsHit[] = [];
  for (const hit of hits) {
    const source = hit._source || {};
    const form = String(source.form || source.root_form || "");
    const accession = String(source.adsh || String(hit._id || "").split(":")[0] || "");
    const cik = String(((source.ciks as string[] | undefined) || [])[0] || "").replace(/^0+/, "");
    if (!/^D(\/A)?$/.test(form) || !/^\d{10}-\d{2}-\d{6}$/.test(accession) || !cik) continue;
    const name = String(((source.display_names as string[] | undefined) || [])[0] || "").replace(/\s*\(CIK \d+\)\s*$/, "").replace(/\s*\([A-Z0-9, -]+\)\s*$/, "").trim();
    const states = [...((source.biz_states as string[] | undefined) || []), ...((source.inc_states as string[] | undefined) || [])].map((value) => String(value).toUpperCase());
    out.push({ entry: { formType: form, companyName: name, cik, filedOn: String(source.file_date || ""), path: `edgar/data/${cik}/${accession}.txt` }, states });
  }
  return out;
}

export async function checkSec(raise: FreeRaise, deps: SourceDeps): Promise<SourceVerdict> {
  const method: MethodKey = "raise:sec";
  if (!deps.secUserAgent) return miss(method, "error", "SEC_USER_AGENT not set");
  let payload: unknown;
  try {
    const response = await deps.fetcher(secSearchUrl(raise.companyName, raise.announcedOn), { headers: { "User-Agent": deps.secUserAgent, "Accept-Encoding": "gzip, deflate" }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) { await response.text().catch(() => ""); return miss(method, httpOutcome(response.status), `EFTS HTTP ${response.status}`); }
    payload = await response.json();
  } catch (error) {
    return miss(method, "error", `EFTS ${(error as Error).message.slice(0, 120)}`);
  }
  const named = parseEftsHits(payload)
    .filter((hit) => sameCompanyName(hit.entry.companyName, raise.companyName) && daysBetween(hit.entry.filedOn, raise.announcedOn) <= SEC_WINDOW_DAYS)
    .sort((a, b) => daysBetween(a.entry.filedOn, raise.announcedOn) - daysBetween(b.entry.filedOn, raise.announcedOn));
  if (!named.length) return miss(method, "answered", "no Form D from an entity with this exact name within 60 days");
  const best = named[0];
  const receipt = primaryDocUrl(best.entry);
  let soldUsd: number | null = null;
  if (receipt && (raise.amountUsd || isShortOrCommonName(raise.companyName))) {
    try {
      await deps.sleep(150);
      const doc = await deps.fetcher(receipt, { headers: { "User-Agent": deps.secUserAgent }, signal: AbortSignal.timeout(20_000) });
      if (doc.ok) { const filing = parseFormD(await doc.text()); soldUsd = filing.totalAmountSold && filing.totalAmountSold > 0 ? filing.totalAmountSold : null; } else await doc.text().catch(() => "");
    } catch { /* the filing exists; the amount is a bonus */ }
  }
  const amountMatches = amountClose(raise.amountUsd, soldUsd);
  if (isShortOrCommonName(raise.companyName)) {
    const stateMatches = Boolean(raise.region && best.states.includes(raise.region.toUpperCase()));
    if (!amountMatches && !stateMatches) return miss(method, "answered", `Form D for "${best.entry.companyName}" found but the name is short/common and neither amount nor state matches`);
  }
  const amountNote = soldUsd ? `; Form D equity sold $${(soldUsd / 1e6).toFixed(1)}M${amountMatches ? " (matches)" : ""}` : "";
  return { method, outcome: "answered", status: "confirmed", by: "free:sec", receipt, detail: `Form D filed ${best.entry.filedOn} by ${best.entry.companyName}${amountNote}` };
}

// ------------------------------------------------------------------ Google News

export const NEWS_WINDOW_DAYS = 45;

export function googleNewsUrl(companyName: string) {
  return `https://news.google.com/rss/search?q=${encodeURIComponent(`"${companyName}"`)}+(raises+OR+funding+OR+Series)+when:60d&hl=en-US&gl=US&ceid=US:en`;
}

export type NewsHit = { title: string; link: string; pubDate: string; publisher: string; publisherHost: string };

/** Google News items: title "Headline - Publisher" plus <source url="...">Publisher</source>. */
export function googleNewsHits(xml: string): NewsHit[] {
  const out: NewsHit[] = [];
  for (const block of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
    const item = rssItems(block[0])[0];
    if (!item) continue;
    const source = block[0].match(/<source[^>]*url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/);
    const publisher = (source?.[2] || item.title.match(/ - ([^-]+)$/)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    out.push({
      title: item.title.replace(/ - [^-]+$/, "").trim(), link: item.link, pubDate: item.pubDate, publisher,
      publisherHost: source ? registrableHost(source[1]) : "",
    });
  }
  return out;
}

export function judgeNews(raise: FreeRaise, hits: NewsHit[]): SourceVerdict {
  const method: MethodKey = "raise:news";
  const originalHost = registrableHost(raise.sourceUrl);
  const shortName = isShortOrCommonName(raise.companyName);
  const domainLabel = raise.companyDomain?.toLowerCase();
  let conflict: { hit: NewsHit; note: string } | null = null;
  for (const hit of hits) {
    const published = Date.parse(hit.pubDate);
    if (!Number.isFinite(published) || daysBetween(new Date(published).toISOString().slice(0, 10), raise.announcedOn) > NEWS_WINDOW_DAYS) continue;
    if (hit.publisherHost && originalHost && hit.publisherHost === originalHost) continue; // the source we already had
    if (!textNamesCompany(hit.title, raise.companyName) || !mentionsFunding(hit.title)) continue;
    const mention = fundingMention(hit.title);
    const verdict = compareMention(raise, mention);
    if (verdict === "match") {
      // A short/common name needs the amount (or the domain) to agree, not just a round label.
      const amountAgrees = amountClose(raise.amountUsd, mention.amountUsd);
      const domainNamed = Boolean(domainLabel && hit.title.toLowerCase().includes(domainLabel));
      if (shortName && !amountAgrees && !domainNamed) continue;
      return { method, outcome: "answered", status: "confirmed", by: "free:news", receipt: hit.link, detail: `"${hit.title}" (${hit.publisher || "unknown publisher"}, ${hit.pubDate})` };
    }
    if (verdict === "mismatch" && !shortName && !conflict) {
      conflict = { hit, note: `"${hit.title}" says ${mention.round}${mention.amountUsd ? ` $${(mention.amountUsd / 1e6).toFixed(1)}M` : ""}; we have ${raise.roundType}${raise.amountUsd ? ` $${(raise.amountUsd / 1e6).toFixed(1)}M` : ""}` };
    }
  }
  if (conflict) return { method, outcome: "answered", status: "conflicting", by: "free:news", receipt: conflict.hit.link, detail: conflict.note };
  return miss(method, "answered", "no independent headline naming the company with this round or amount");
}

export async function checkNews(raise: FreeRaise, deps: SourceDeps): Promise<SourceVerdict> {
  const method: MethodKey = "raise:news";
  try {
    const response = await deps.fetcher(googleNewsUrl(raise.companyName), { headers: { "User-Agent": "Mozilla/5.0 (compatible; OH-SHI free-check)" }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) { await response.text().catch(() => ""); return miss(method, httpOutcome(response.status), `Google News HTTP ${response.status}`); }
    const xml = readablePage((await response.text()).slice(0, 3_000_000));
    if (!/<rss[\s>]/.test(xml)) return miss(method, "blocked", "Google News returned a non-RSS page");
    return judgeNews(raise, googleNewsHits(xml));
  } catch (error) {
    return miss(method, "error", `Google News ${(error as Error).message.slice(0, 120)}`);
  }
}

// ------------------------------------------------------------------ company site

export const SITE_PATHS = ["/", "/blog", "/news", "/press", "/newsroom"] as const;
const CHALLENGE = /just a moment|attention required|verify you are human|enable javascript and cookies|access denied/i;

/** Sentences that talk about funding and carry a round or an amount. */
export function siteFundingMentions(text: string) {
  const mentions: Array<{ sentence: string; round: RoundType; amountUsd: number | null }> = [];
  for (const sentence of text.split(/(?<=[.!?])\s+|\s[|·•]\s/)) {
    if (sentence.length > 400 || !mentionsFunding(sentence)) continue;
    const mention = fundingMention(sentence);
    if (mention.round !== "unknown" || mention.amountUsd) mentions.push({ sentence: sentence.trim(), ...mention });
  }
  return mentions;
}

export async function checkSite(raise: FreeRaise, deps: SourceDeps): Promise<SourceVerdict> {
  const method: MethodKey = "raise:site";
  if (!raise.companyDomain) return miss(method, "error", "no domain");
  let loaded = 0;
  let blocked = 0;
  let robots = 0;
  for (const path of SITE_PATHS) {
    const url = `https://${raise.companyDomain}${path}`;
    try {
      const page = await deps.driver.get(url);
      if (page.status === 403 || page.status === 429 || CHALLENGE.test(page.text.slice(0, 500))) { blocked += 1; continue; }
      if (page.status >= 400) continue;
      loaded += 1;
      for (const mention of siteFundingMentions(page.text)) {
        if (compareMention(raise, mention) === "match") {
          return { method, outcome: "answered", status: "confirmed", by: "free:site", receipt: page.finalUrl || url, detail: `"${mention.sentence.slice(0, 200)}"` };
        }
      }
    } catch (error) {
      if (error instanceof RobotsDisallowed) robots += 1;
    }
  }
  // Own-site mentions never raise a conflict: pages routinely list older rounds.
  if (loaded) return miss(method, "answered", `${loaded} page(s) read, no matching round or amount`);
  if (blocked) return miss(method, "blocked", `${blocked} page(s) blocked`);
  return miss(method, robots ? "answered" : "error", robots ? "robots.txt disallows the site's pages" : "no page loaded");
}
