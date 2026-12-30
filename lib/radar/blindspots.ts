/**
 * Free checks for blind spots the main pipeline can't see by itself
 * (ranked list in docs/radar.md, "Catching mistakes early").
 */
import { normalizeCompanyName, type RaiseRecord } from "./raises";
import type { ContextJob } from "./compute-trackers";

/** #3 wrong domain: does the homepage name the company? */
export function homepageNamesCompany(html: string, companyName: string) {
  const key = normalizeCompanyName(companyName);
  if (key.length < 3) return false;
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  const ogName = (html.match(/property=["']og:site_name["'][^>]*content=["']([^"']+)/i)?.[1] || "");
  const head = html.slice(0, 40_000).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^<>]+>/g, " ");
  return [title, ogName, head].some((text) => normalizeCompanyName(text).includes(key));
}

/** #4 old round shown as new. Returns a problem, or null when the dates look fresh. */
export function staleRaiseProblem(raise: Pick<RaiseRecord, "announcedOn">, now: Date, firstSale?: string | null, maxAgeDays = 60) {
  const announced = Date.parse(`${raise.announcedOn}T00:00:00Z`);
  if (!Number.isFinite(announced)) return "no usable date";
  const age = Math.round((now.getTime() - announced) / 86_400_000);
  if (age > maxAgeDays) return `announced ${age} days ago`;
  if (age < -2) return "dated in the future";
  if (firstSale) {
    const sold = Date.parse(`${firstSale}T00:00:00Z`);
    const gap = Math.round((announced - sold) / 86_400_000);
    if (Number.isFinite(sold) && gap > 365) return `first sale ${gap} days before the filing (old round, late filing)`;
  }
  return null;
}

/** #5 raised but no job board found: the Verified tier can't see them. */
export function raisedWithoutBoard(
  companies: Array<{ name: string; domain: string; careersUrl: string; openJobCount: number; latestFundingDate: string | null }>,
  raises: Array<{ companyDomain: string | null; announcedOn: string }>,
  now: Date,
) {
  const latest = new Map<string, string>();
  for (const raise of raises) {
    if (raise.companyDomain && (!latest.has(raise.companyDomain) || raise.announcedOn > latest.get(raise.companyDomain)!)) latest.set(raise.companyDomain, raise.announcedOn);
  }
  return companies.flatMap((company) => {
    const raised = latest.get(company.domain) || company.latestFundingDate;
    if (!raised || company.careersUrl || company.openJobCount > 0) return [];
    const days = Math.round((now.getTime() - Date.parse(raised)) / 86_400_000);
    return days >= 14 && days <= 120 ? [`${company.name} (${company.domain}), raised ${days} days ago`] : [];
  });
}

/** #7 ghost check: a fixed sample of open postings first seen over 90 days ago. */
export function oldPostingSample(jobs: ContextJob[], now: Date, count: number, seed: string) {
  const old = jobs.filter((job) => (job.status === "verified_open" || job.status === "open") && job.url &&
    now.getTime() - Date.parse(job.firstSeenAt) > 90 * 86_400_000);
  let state = [...seed].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 11);
  const pool = [...old];
  const picked: ContextJob[] = [];
  while (pool.length && picked.length < count) {
    state = (state * 1_103_515_245 + 12_345) >>> 0;
    picked.push(pool.splice(state % pool.length, 1)[0]);
  }
  return picked;
}

const GONE_TEXT = /no longer (available|accepting|open|active)|job (is )?not found|position has been filled|this job has expired|page not found|job you are looking for/i;

/** Did a posting URL still show the job? */
export function postingStillLive(status: number, requestedUrl: string, finalUrl: string, body: string) {
  if (status >= 400) return false;
  if (GONE_TEXT.test(body.slice(0, 60_000))) return false;
  // Redirected from the posting to the board's front page means it closed.
  const requested = new URL(requestedUrl);
  const landed = new URL(finalUrl);
  if (landed.pathname.replace(/\/+$/, "").split("/").length < requested.pathname.replace(/\/+$/, "").split("/").length) return false;
  return true;
}

/** #6 provider quality: failed calls per OpenRouter provider. */
export function providerFailureRates(calls: Record<string, number>, errors: Record<string, number>) {
  const failed = new Map<string, number>();
  for (const [reason, count] of Object.entries(errors)) {
    const provider = reason.match(/\[provider:([^\]]+)\]/)?.[1];
    if (provider) failed.set(provider, (failed.get(provider) || 0) + count);
  }
  return [...new Set([...Object.keys(calls), ...failed.keys()])].map((provider) => {
    const ok = calls[provider] || 0;
    const bad = failed.get(provider) || 0;
    return { provider, calls: ok, failed: bad, rate: ok ? bad / ok : 1 };
  }).sort((a, b) => b.rate - a.rate);
}
