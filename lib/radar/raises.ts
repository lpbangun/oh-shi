/**
 * Raises from every source normalize to one shape and one de-duplication key,
 * so a Form D filing, a TechCrunch story and a founder's X post about the same
 * round become a single raise with several pieces of evidence.
 */
import { onPostSite } from "../raise-jobs";

export type RaiseSourceKind = "form_d" | "news" | "x" | "treg_feed";

export type RoundType =
  | "pre_seed" | "seed" | "series_a" | "series_b" | "series_c"
  | "series_d_plus" | "growth" | "ipo" | "unknown";

export type ConfirmStatus = "confirmed" | "conflicting" | "not_found";

export type RaiseRecord = {
  id?: string;
  companyName: string;
  companyDomain: string | null;
  roundType: RoundType;
  roundInferred: boolean;
  amountUsd: number | null;
  announcedOn: string; // YYYY-MM-DD
  sourceKind: RaiseSourceKind;
  sourceUrl: string;
  evidenceUrl: string;
  investors: string[];
  industry: string | null;
  region: string | null; // US state / CA province code, or country
  country: "US" | "CA" | "other" | null;
  confidence: number; // 0-100
  /** Optional paid confirmation (Aviato). Never required for a raise to show. */
  confirmedBy?: string | null;
  confirmedAt?: string | null;
  confirmStatus?: ConfirmStatus | null;
};

const ROUND_PATTERNS: Array<[RegExp, RoundType]> = [
  [/\bpre[-\s]?seed\b/i, "pre_seed"],
  [/\bseed\b/i, "seed"],
  [/\bseries\s*a\b/i, "series_a"],
  [/\bseries\s*b\b/i, "series_b"],
  [/\bseries\s*c\b/i, "series_c"],
  [/\bseries\s*[d-k]\b/i, "series_d_plus"],
  [/\b(growth|late[-\s]stage|private equity)\b/i, "growth"],
  [/\b(ipo|initial public offering|goes public)\b/i, "ipo"],
];

export function roundTypeFromText(text: string): RoundType {
  for (const [pattern, round] of ROUND_PATTERNS) if (pattern.test(text)) return round;
  return "unknown";
}

/** "$14M", "$1.2 billion", "US$ 500K", "€20m" (non-USD left null). */
export function amountUsdFromText(text: string): number | null {
  const match = text.match(/(?:US)?\$\s?(\d+(?:[.,]\d+)?)\s*(k|thousand|m|mn|million|b|bn|billion)\b/i);
  if (!match) return null;
  const value = Number(match[1].replace(",", "."));
  const unit = match[2].toLowerCase();
  const multiplier = unit.startsWith("k") || unit === "thousand" ? 1e3
    : unit.startsWith("b") ? 1e9 : 1e6;
  const amount = Math.round(value * multiplier);
  return amount > 0 ? amount : null;
}

/**
 * When a source gives only an amount (Form D), infer a round from typical US
 * 2025-2026 round sizes. Marked inferred and never shown as fact.
 */
export function roundFromAmount(amountUsd: number | null): RoundType {
  if (!amountUsd) return "unknown";
  if (amountUsd < 1_500_000) return "pre_seed";
  if (amountUsd < 6_000_000) return "seed";
  if (amountUsd < 25_000_000) return "series_a";
  if (amountUsd < 60_000_000) return "series_b";
  if (amountUsd < 120_000_000) return "series_c";
  return "series_d_plus";
}

/** Two amounts agree when both are known and within 25% of the larger. */
export const amountClose = (a: number | null | undefined, b: number | null | undefined) => Boolean(a && b && Math.abs(a - b) / Math.max(a, b) <= 0.25);

export function normalizeCompanyName(name: string) {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(inc|incorporated|llc|l\.l\.c|corp|corporation|co|ltd|limited|labs?|technologies|technology|holdings|ai|hq|plc|pbc)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

export function raiseDedupeKey(raise: Pick<RaiseRecord, "companyName" | "companyDomain" | "roundType" | "announcedOn">) {
  const identity = raise.companyDomain || normalizeCompanyName(raise.companyName);
  // Same company within the same ~45-day bucket is the same round unless the
  // round label differs and both are known.
  const bucket = Math.floor(Date.parse(`${raise.announcedOn}T00:00:00Z`) / (45 * 86_400_000));
  return `${identity}:${raise.roundType === "unknown" ? "any" : raise.roundType}:${bucket}`;
}

const SOURCE_RANK: Record<RaiseSourceKind, number> = { form_d: 3, news: 2, treg_feed: 2, x: 1 };

const fromPost = (record: RaiseRecord) => record.sourceKind === "x" || onPostSite(record.sourceUrl);

/**
 * Merge raises that describe the same round. The earliest date wins, a known
 * round label beats an inferred one, and the higher-ranked source supplies
 * the amount when sources disagree.
 */
export function mergeRaises(records: RaiseRecord[]) {
  const merged = new Map<string, RaiseRecord & { evidence: string[] }>();
  const byIdentity = new Map<string, string[]>();
  for (const record of records) {
    if (!normalizeCompanyName(record.companyName) && !record.companyDomain) continue;
    const identities = [record.companyDomain, `name:${normalizeCompanyName(record.companyName)}`]
      .filter((value): value is string => Boolean(value) && value !== "name:");
    const candidates = [...new Set(identities.flatMap((identity) => byIdentity.get(identity) || []))];
    const day = Date.parse(`${record.announcedOn}T00:00:00Z`);
    const existingKey = candidates.find((key) => {
      const existing = merged.get(key)!;
      const close = Math.abs(Date.parse(`${existing.announcedOn}T00:00:00Z`) - day) <= 45 * 86_400_000;
      const compatible = existing.roundType === record.roundType ||
        existing.roundInferred || record.roundInferred ||
        existing.roundType === "unknown" || record.roundType === "unknown";
      return close && compatible;
    });
    if (!existingKey) {
      const key = record.id || raiseDedupeKey(record);
      const evidence = (record as RaiseRecord & { evidence?: string[] }).evidence || [record.evidenceUrl];
      merged.set(key, { ...record, id: key, investors: [...record.investors], evidence: [...evidence] });
      for (const identity of identities) byIdentity.set(identity, [...(byIdentity.get(identity) || []), key]);
      continue;
    }
    const current = merged.get(existingKey)!;
    // A post can point to a raise, but it never changes what a filing or a news story says about it, and those replace the facts of a post.
    if (fromPost(record) && !fromPost(current)) {
      if (!current.evidence.includes(record.evidenceUrl)) current.evidence.push(record.evidenceUrl);
      continue;
    }
    const onlyPost = !fromPost(record) && fromPost(current);
    if (onlyPost) {
      current.sourceKind = record.sourceKind;
      current.sourceUrl = record.sourceUrl;
      current.evidenceUrl = record.evidenceUrl;
      current.announcedOn = record.announcedOn;
      if (record.amountUsd) current.amountUsd = record.amountUsd;
      if (record.roundType !== "unknown") {
        current.roundType = record.roundType;
        current.roundInferred = record.roundInferred;
      }
    }
    if (record.announcedOn < current.announcedOn) current.announcedOn = record.announcedOn;
    if ((current.roundInferred || current.roundType === "unknown") && !record.roundInferred && record.roundType !== "unknown") {
      current.roundType = record.roundType;
      current.roundInferred = false;
    }
    if (record.amountUsd && !current.confirmedBy && (!current.amountUsd || SOURCE_RANK[record.sourceKind] > SOURCE_RANK[current.sourceKind])) {
      current.amountUsd = record.amountUsd;
    }
    if (!current.companyDomain && record.companyDomain) {
      current.companyDomain = record.companyDomain;
      byIdentity.set(record.companyDomain, [...(byIdentity.get(record.companyDomain) || []), existingKey]);
    }
    if (!current.confirmStatus && record.confirmStatus) {
      current.confirmStatus = record.confirmStatus;
      current.confirmedBy = record.confirmedBy ?? null;
      current.confirmedAt = record.confirmedAt ?? null;
    }
    current.industry ||= record.industry;
    current.region ||= record.region;
    current.country ||= record.country;
    current.investors = [...new Set([...current.investors, ...record.investors])];
    current.confidence = onlyPost ? record.confidence : Math.min(100, Math.max(current.confidence, record.confidence) + 10);
    if (!current.evidence.includes(record.evidenceUrl)) current.evidence.push(record.evidenceUrl);
  }
  return [...merged.values()].sort((a, b) => b.announcedOn.localeCompare(a.announcedOn) || a.companyName.localeCompare(b.companyName));
}

export function companyKey(record: Pick<RaiseRecord, "companyDomain" | "companyName">) {
  return record.companyDomain || `name:${normalizeCompanyName(record.companyName)}`;
}

export function inUsCanada(raise: Pick<RaiseRecord, "country">) {
  return raise.country === "US" || raise.country === "CA" || raise.country === null;
}
