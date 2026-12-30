import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { BOARD_MIN_ROLES, BOARD_SAME_DATE_SHARE, MAX_AGE_DAYS } from "@/lib/home/long-open";

const PROVIDER_LABELS: Record<string, string> = {
  ashby: "Ashby", greenhouse: "Greenhouse", lever: "Lever", workable: "Workable",
  recruitee: "Recruitee", personio: "Personio", smartrecruiters: "SmartRecruiters",
  rippling: "Rippling", breezy: "Breezy", gem: "Gem", bamboohr: "BambooHR",
  yc: "YC", structured: "its own careers page",
};
export const providerLabel = (provider: string) => PROVIDER_LABELS[provider] || provider;

export type CompanySource = { provider: string; careersUrl: string; lastSuccessfulAt: string | null };

/** The board we read this company's roles from, if any. */
export async function getCompanySource(companyId: string): Promise<CompanySource | null> {
  await ensureDatabase();
  return env.DB.prepare(`SELECT provider, careers_url AS careersUrl, last_successful_at AS lastSuccessfulAt
    FROM company_sources WHERE company_id = ? AND enabled = 1 AND discovery_status = 'active'
    ORDER BY last_successful_at DESC LIMIT 1`).bind(companyId).first<CompanySource>();
}

export type AgeSplit = { under90: number; d90to180: number; d180to365: number; over365: number; total: number; skipped: boolean };

/** Same age rule and exclusions as the home page, for one company's open roles. */
export function ageSplit(roles: { publishedAt?: string | null; firstSeenAt: string }[], now = Date.now()): AgeSplit {
  const split: AgeSplit = { under90: 0, d90to180: 0, d180to365: 0, over365: 0, total: 0, skipped: false };
  const dated = roles.map((role) => {
    const ts = role.publishedAt || role.firstSeenAt;
    const ms = Date.parse(ts);
    return { day: Number.isNaN(ms) ? "" : new Date(ms).toISOString().slice(0, 10), age: (now - ms) / 86_400_000 };
  });
  const perDay = new Map<string, number>();
  for (const item of dated) perDay.set(item.day, (perDay.get(item.day) || 0) + 1);
  if (dated.length >= BOARD_MIN_ROLES && Math.max(0, ...perDay.values()) >= BOARD_SAME_DATE_SHARE * dated.length) {
    return { ...split, skipped: true };
  }
  for (const { age } of dated) {
    if (Number.isNaN(age) || age < 0 || age > MAX_AGE_DAYS) continue;
    split.total += 1;
    if (age <= 90) split.under90 += 1;
    else if (age <= 180) split.d90to180 += 1;
    else if (age <= 365) split.d180to365 += 1;
    else split.over365 += 1;
  }
  return split;
}
