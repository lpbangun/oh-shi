/** Which raises the daily lookup reads today, and what it sends to the site. Pure. */
import { registrableDomain } from "../domain-registry";

export type LookupRaise = {
  id: string; company_name: string; company_domain: string | null; round_type: string; amount_usd: number | null;
  announced_on: string; source_kind: string; country?: string | null; evidence: string[];
};
export type LookupMark = { at: string; tries: number; outcome: string; domain?: string; jobs?: number };
export type LookupState = Record<string, LookupMark>;

/**
 * The owner's rule: "early stage" is Seed and Series A, not pre-seed, so these
 * go first. Later rounds follow, because the raises page shows them too.
 */
export const EARLY_ROUNDS = new Set(["seed", "series_a"]);
const priority = (raise: LookupRaise) => EARLY_ROUNDS.has(raise.round_type) ? 0 : raise.round_type === "pre_seed" ? -1 : 1;
/** A company often publishes its first roles some weeks after the raise, so look again. */
export const RETRY_DAYS = 14;
export const MAX_TRIES = 5;

export function raisesToLookUp(raises: LookupRaise[], liveDomains: Set<string>, state: LookupState, limit: number, now = new Date()) {
  const seen = new Set<string>();
  return [...raises]
    .sort((a, b) => priority(a) - priority(b) || b.announced_on.localeCompare(a.announced_on))
    .filter((raise) => {
      if (priority(raise) < 0) return false;
      // The public list holds US and Canada raises, and some with no stated country (Earendil).
      // Those stay in: the Worker publishes a company only when it has a US or Canada job.
      if (raise.country && raise.country !== "US" && raise.country !== "CA") return false;
      const domain = raise.company_domain ? registrableDomain(raise.company_domain) : "";
      if (domain && liveDomains.has(domain)) return false;
      const key = domain || raise.company_name.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (seen.has(key)) return false;
      seen.add(key);
      const mark = state[raise.id];
      return !mark || (mark.tries < MAX_TRIES && now.getTime() - Date.parse(mark.at) >= RETRY_DAYS * 86_400_000);
    })
    .slice(0, limit);
}

export type LookupFinding = { raise: LookupRaise; domain: string | null; websiteUrl: string | null; boardUrl: string | null; pageUrl: string | null; jobs?: number };

/** The site a raise already has is never replaced: a different proven site is reported for a person to check. */
export const storedSiteDiffers = ({ raise, domain }: LookupFinding) =>
  Boolean(domain && raise.company_domain && registrableDomain(raise.company_domain) !== registrableDomain(domain));

export function domainRecord(finding: LookupFinding) {
  const { raise, domain, websiteUrl } = finding;
  const evidenceUrl = raise.evidence.find((url) => url.startsWith("https://"));
  if (!domain || !websiteUrl?.startsWith("https://") || !evidenceUrl || storedSiteDiffers(finding)) return null;
  return { raiseId: raise.id, companyName: raise.company_name, domain, websiteUrl, sourceKind: raise.source_kind, evidenceUrl, announcedOn: raise.announced_on, homepageEvidence: true };
}

/** The Worker reads the board or the page again before it publishes anything. */
export function boardResult(finding: LookupFinding) {
  if (!domainRecord(finding) || (!finding.boardUrl && !finding.pageUrl)) return null;
  return { domain: finding.domain as string, evidenceUrls: finding.boardUrl ? [finding.boardUrl] : [], structuredUrl: finding.boardUrl ? null : finding.pageUrl, pages: [], error: null };
}

/** Leaves out the companies whose jobs would take the site over its open job cap. */
export function withinJobRoom(findings: LookupFinding[], room: number) {
  let used = 0;
  return findings.filter((finding) => {
    const jobs = boardResult(finding) ? finding.jobs || 0 : 0;
    if (used + jobs > room) return false;
    used += jobs;
    return true;
  });
}
