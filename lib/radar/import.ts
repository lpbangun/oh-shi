/**
 * Validation for the runner's batched writes. Rejects the whole batch on any
 * invalid record so a partial write never happens silently.
 */
import { isNotCompanySite } from "./domain-resolve";
import type { RaiseRecord } from "./raises";

const ROUNDS = new Set(["pre_seed", "seed", "series_a", "series_b", "series_c", "series_d_plus", "growth", "ipo", "unknown"]);
const SOURCES = new Set(["form_d", "news", "x", "treg_feed"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/;

function httpsUrl(value: unknown) {
  try { return typeof value === "string" && new URL(value).protocol === "https:"; } catch { return false; }
}

export function validateRaise(value: unknown): RaiseRecord | string {
  const item = value as Record<string, unknown>;
  if (!item || typeof item !== "object") return "not an object";
  if (typeof item.companyName !== "string" || !item.companyName.trim() || item.companyName.length > 200) return "companyName";
  if (item.companyDomain !== null && (typeof item.companyDomain !== "string" || !DOMAIN.test(item.companyDomain))) return "companyDomain";
  if (!ROUNDS.has(String(item.roundType))) return "roundType";
  if (typeof item.announcedOn !== "string" || !DATE.test(item.announcedOn)) return "announcedOn";
  if (!SOURCES.has(String(item.sourceKind))) return "sourceKind";
  if (!httpsUrl(item.sourceUrl) || !httpsUrl(item.evidenceUrl)) return "sourceUrl/evidenceUrl";
  if (item.amountUsd !== null && !(Number.isFinite(item.amountUsd) && Number(item.amountUsd) > 0)) return "amountUsd";
  const confidence = Number(item.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 100) return "confidence";
  const status = item.confirmStatus;
  if (status !== undefined && status !== null && !["confirmed", "conflicting", "not_found"].includes(String(status))) return "confirmStatus";
  return {
    companyName: item.companyName.trim(),
    // The site that wrote the story (dealroom.co, theailandscape.com) is not the company's website.
    companyDomain: item.companyDomain && !isNotCompanySite(item.companyDomain as string, [item.sourceUrl as string, item.evidenceUrl as string], item.companyName) ? item.companyDomain as string : null,
    roundType: item.roundType as RaiseRecord["roundType"],
    roundInferred: Boolean(item.roundInferred),
    amountUsd: item.amountUsd === null ? null : Math.round(Number(item.amountUsd)),
    announcedOn: item.announcedOn,
    sourceKind: item.sourceKind as RaiseRecord["sourceKind"],
    sourceUrl: item.sourceUrl as string,
    evidenceUrl: item.evidenceUrl as string,
    investors: Array.isArray(item.investors) ? item.investors.map(String).slice(0, 20) : [],
    industry: typeof item.industry === "string" ? item.industry.slice(0, 100) : null,
    region: typeof item.region === "string" ? item.region.slice(0, 20) : null,
    country: item.country === "US" || item.country === "CA" || item.country === "other" ? item.country : null,
    confidence: Math.round(confidence),
    confirmedBy: typeof item.confirmedBy === "string" ? item.confirmedBy.slice(0, 40) : null,
    confirmedAt: typeof item.confirmedAt === "string" && DATE.test(item.confirmedAt.slice(0, 10)) ? item.confirmedAt.slice(0, 30) : null,
    confirmStatus: (status as RaiseRecord["confirmStatus"]) ?? null,
  };
}

export const IMPORT_KINDS = ["raises", "x_posts", "linkedin", "headcount", "profiles", "trackers", "spend", "confirmations", "free_check_ledger", "company_funding", "company_fields", "next_role_forecasts", "next_role_scores"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
export const IMPORT_BATCH_LIMIT = 500;
