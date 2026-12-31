/** Which raises the daily lookup reads today, and what it sends to the site. Pure. */
import { registrableDomain } from "../domain-registry";
import type { CheckOutcome } from "./raise-checks";

export type LookupRaise = {
  id: string; company_name: string; company_domain: string | null; round_type: string; amount_usd: number | null;
  announced_on: string; source_kind: string; country?: string | null; evidence: string[];
};
export type LookupMark = { at: string; tries: number; outcome: string; domain?: string; websiteUrl?: string; jobs?: number };
export type LookupState = Record<string, LookupMark>;

/**
 * The owner's rule: "early stage" is Seed and Series A, not pre-seed, so these
 * go first. Later rounds follow, because the raises page shows them too.
 */
export const EARLY_ROUNDS = new Set(["seed", "series_a"]);
const priority = (raise: LookupRaise) => EARLY_ROUNDS.has(raise.round_type) ? 0 : raise.round_type === "pre_seed" ? 2 : 1;
/** A company that raised in this time is checked again and again, whatever the round: every day in the first week, then every week. */
export const RECENT_DAYS = 30, FIRST_DAYS = 7;
/** Less than 24 hours and 7 days, because a daily run does not start at the same minute. */
const DAILY_HOURS = 18, WEEKLY_HOURS = 6.5 * 24, FAILED_HOURS = 1;
/** An older raise: a company often publishes its first roles some weeks later, so look again. */
export const RETRY_DAYS = 14;
export const MAX_TRIES = 5;

const HOUR = 3_600_000;
const raisedWithin = (raise: LookupRaise, days: number, now: Date) => raise.announced_on >= new Date(now.getTime() - days * 24 * HOUR).toISOString().slice(0, 10);
export const isRecent = (raise: LookupRaise, now = new Date()) => raisedWithin(raise, RECENT_DAYS, now);
/** A new raise, a check that failed and a company that waits for room on the site: every day. */
const isDaily = (raise: LookupRaise, mark: LookupMark, now: Date) => raisedWithin(raise, FIRST_DAYS, now) || mark.outcome === "check_failed" || mark.outcome === "over_job_limit";
/** Two reports of one raise, or two rounds of one company, are one check. */
export const raiseKey = (raise: LookupRaise) => (raise.company_domain ? registrableDomain(raise.company_domain) : "") || raise.company_name.toLowerCase().replace(/[^a-z0-9]+/g, "");
// The public list holds US and Canada raises, and some with no stated country (Earendil).
// Those stay in: the Worker publishes a company only when it has a US or Canada job.
const inScope = (raise: LookupRaise) => !raise.country || raise.country === "US" || raise.country === "CA";
export const isOnSite = (raise: LookupRaise, liveDomains: Set<string>) => Boolean(raise.company_domain && liveDomains.has(registrableDomain(raise.company_domain)));

/** First the raises of the last 30 days, those that nobody checked yet before the others; then older ones. */
export function raisesToLookUp(raises: LookupRaise[], liveDomains: Set<string>, state: LookupState, limit: number, now = new Date()) {
  const seen = new Set<string>();
  const age = (raise: LookupRaise) => { const mark = state[raise.id]; return mark ? now.getTime() - Date.parse(mark.at) : Number.POSITIVE_INFINITY; };
  const isDue = (raise: LookupRaise) => {
    const mark = state[raise.id];
    if (!mark) return isRecent(raise, now) || raise.round_type !== "pre_seed";
    if (isRecent(raise, now)) return age(raise) >= (mark.outcome === "check_failed" ? FAILED_HOURS : isDaily(raise, mark, now) ? DAILY_HOURS : WEEKLY_HOURS) * HOUR;
    return (mark.tries < MAX_TRIES || raisedWithin(raise, RECENT_DAYS + MAX_TRIES * RETRY_DAYS, now)) && raise.round_type !== "pre_seed" && age(raise) >= RETRY_DAYS * 24 * HOUR;
  };
  return raises
    .filter((raise) => inScope(raise) && !isOnSite(raise, liveDomains))
    .sort((a, b) => Number(isRecent(b, now)) - Number(isRecent(a, now)) || Number(Boolean(state[a.id])) - Number(Boolean(state[b.id])) ||
      priority(a) - priority(b) || b.announced_on.localeCompare(a.announced_on))
    .filter((raise) => {
      const key = raiseKey(raise);
      if (seen.has(key)) return false;
      seen.add(key);
      return isDue(raise);
    })
    .slice(0, limit);
}

/** The website that an earlier check proved, so a daily check needs no search. */
export function knownSite(raise: LookupRaise, mark: LookupMark | undefined) {
  if (!mark?.domain || raise.company_domain && registrableDomain(raise.company_domain) !== registrableDomain(mark.domain)) return null;
  return { domain: mark.domain, websiteUrl: mark.websiteUrl || `https://${mark.domain}/` };
}

/** How many of the raises of the last 30 days have a check that is not late: from the last 24 hours, or from the last 7 days for a raise that is checked weekly. The site reads the boards of its own companies all day. */
export function checkedInTime(raises: LookupRaise[], liveDomains: Set<string>, state: LookupState, now = new Date()) {
  const recent = raises.filter((raise) => inScope(raise) && isRecent(raise, now));
  const checked = recent.filter((raise) => {
    const mark = state[raise.id];
    return isOnSite(raise, liveDomains) || mark && now.getTime() - Date.parse(mark.at) < (isDaily(raise, mark, now) ? 1 : 7) * 24 * HOUR;
  });
  return { recent: recent.length, checked: checked.length };
}

export type CheckFacts = {
  domain: string | null; searchFailed: boolean; held: boolean;
  /** A board or a careers page that we sent, and the answer of the site; null when nothing was sent. */
  sent: string | null; found: boolean;
  /** Jobs that we may not send: the proven website differs from the one on the raise, so a person must look. */
  needsPerson: boolean;
  careersUrl: string | null; rolesSeen: number; saysItHires: boolean; careersError: string | null; boardNotes: string;
};

/** Pure: one plain answer for each raise. */
export function checkOutcome(facts: CheckFacts): { outcome: CheckOutcome; detail: string | null } {
  const answer = (outcome: CheckOutcome, detail: string | null = null) => ({ outcome, detail });
  if (!facts.domain) return answer(facts.searchFailed ? "check_failed" : "no_website");
  if (facts.held) return answer("over_job_limit");
  if (facts.found) {
    if (!facts.sent || facts.sent === "activated") return answer("open_jobs");
    return answer(facts.sent === "board_has_no_us_jobs" ? "no_us_jobs" : facts.sent.startsWith("failed") ? "check_failed" : "jobs_not_readable", facts.sent);
  }
  if (facts.needsPerson) return answer("jobs_not_readable", "the raise has another website on record");
  if (facts.rolesSeen) return answer("jobs_not_readable", `${facts.rolesSeen} roles on the page, none with enough facts for a US or Canada job`);
  if (/ has no US-eligible jobs/.test(facts.boardNotes)) return answer("no_us_jobs", facts.boardNotes.match(/[a-z]+:\S+ has no US-eligible jobs/)?.[0] || null);
  const down = facts.boardNotes.match(/\b[a-z]+:\S+ HTTP (?:5\d\d|429)/)?.[0];
  if (down) return answer("check_failed", down);
  if (facts.careersUrl) return facts.saysItHires ? answer("jobs_not_readable", "the page speaks of open roles, but we read none") : answer("no_open_jobs");
  return facts.careersError ? answer("check_failed", facts.careersError) : answer("no_careers_page");
}

export type LookupFinding = { raise: LookupRaise; domain: string | null; websiteUrl: string | null; boardUrl: string | null; pageUrl: string | null; jobs?: number; /** An earlier run sent the website. */ known?: boolean };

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

/** The key in raise_checks of a company that has no raise of its own there. */
export const companyCheckId = (domain: string) => `company:${domain}`;

/**
 * Companies whose only source is their Y Combinator page: we look for their own board or careers
 * page, the ones that nobody looked at yet first, each one every 14 days. A disabled source is no source.
 */
export function companiesWithoutOwnBoard(
  companies: Array<{ id: string; name: string; domain: string }>, boards: Array<{ companyId: string; provider: string; enabled: boolean }>,
  state: LookupState, limit: number, now = new Date(),
): LookupRaise[] {
  const fromYc = new Set(boards.filter((board) => board.provider === "yc").map((board) => board.companyId));
  const own = new Set(boards.filter((board) => board.provider !== "yc" && board.enabled).map((board) => board.companyId));
  const pause = (domain: string) => (state[companyCheckId(domain)]?.outcome === "check_failed" ? DAILY_HOURS : RETRY_DAYS * 24) * HOUR;
  const lastLook = (domain: string) => Date.parse(state[companyCheckId(domain)]?.at || "") || 0;
  return companies
    .filter(({ id, domain }) => fromYc.has(id) && !own.has(id) && now.getTime() - lastLook(domain) >= pause(domain))
    .sort((a, b) => lastLook(a.domain) - lastLook(b.domain) || a.domain.localeCompare(b.domain))
    .slice(0, limit)
    .map(({ name, domain }) => ({
      id: companyCheckId(domain), company_name: name, company_domain: domain, round_type: "unknown", amount_usd: null, announced_on: "", source_kind: "news", evidence: [`https://${domain}/`],
    }));
}
