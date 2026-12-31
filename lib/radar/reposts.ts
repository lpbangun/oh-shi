/**
 * LinkedIn reposts, for companies with no public job board: the same role under
 * a new LinkedIn job id, or a card that LinkedIn itself labels "Reposted".
 *
 * A repost is not proof of a fake role: it can be a second hire or a failed hire.
 */
import { isSingleRole } from "../posting-kind";

const DAY = 86_400_000;

export type RepostOptions = { windowDays?: number; maxGapDays?: number };

/** Rows of linkedin_postings (what the LinkedIn job: crawl saw). */
export type LinkedInRepostRow = {
  jobId: string;
  companyDomain: string;
  title: string;
  location?: string | null;
  url: string;
  postedOn: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** LinkedIn's own "Reposted N days ago" label, when the card carried it. */
  reposted?: boolean | number | null;
};

export type LinkedInRepost = {
  /** flagged: LinkedIn labelled the card Reposted. new_id: our history shows the same role under a new job id. */
  kind: "flagged" | "new_id";
  companyDomain: string;
  title: string;
  jobId: string;
  url: string;
  seenAt: string;
  postedOn: string | null;
  previousJobId?: string;
  previousUrl?: string;
  /** Days between the earlier posting last being seen and this one first appearing; negative = earlier one was still listed. */
  gapDays?: number;
  alsoFlagged?: boolean;
};

const CITY = /\b(remote|hybrid|on-?site|in office|usa?|united states|canada|americas|north america|nyc|new york|sf|san francisco|bay area|los angeles|seattle|austin|boston|chicago|denver|miami|atlanta|toronto|vancouver|montreal)\b|,/i;
const STATE = /\b(AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|ON|BC|QC|AB)\b/;
const PLACE = { test: (text: string) => CITY.test(text) || STATE.test(text) };

/**
 * Keeps seniority and team (a Senior role closing and a Staff role opening is
 * not a repost; "Engineer (Backend)" and "(Frontend)" stay apart). Drops a
 * bracketed or dashed tail only when it looks like a place.
 */
export function repostKey(wholeTitle: string) {
  const title = wholeTitle.slice(0, 500);
  return title
    .replace(/\(([^)]*)\)|\[([^\]]*)\]/g, (match, a, b) => (PLACE.test(a ?? b ?? "") && (a ?? b ?? "").split(/\s+/).length <= 4 ? " " : match))
    .replace(/\s[-–—|]\s(.*)$/, (match, tail) => (PLACE.test(tail) && tail.split(/\s+/).length <= 4 ? " " : match))
    .toLowerCase()
    .replace(/\b(remote|hybrid|on-?site)\b/g, " ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY;

const placeKey = (location: string | null | undefined) => (location || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * LinkedIn reposts. Two sources:
 * - flagged: the card said "Reposted N days ago" (stored as reposted=1).
 * - new_id: same company and same normalized title (and same location when both
 *   are known, so one role open in three offices is not a repost) appears under
 *   a new job id within `maxGapDays` after an earlier id was last seen, or while
 *   it is still listed. Each earlier id pairs with at most one later id.
 * LinkedIn is crawled every few weeks, so "last seen" is coarse.
 */
export function findLinkedInReposts(allRows: LinkedInRepostRow[], now: Date, options: RepostOptions = {}): LinkedInRepost[] {
  const rows = allRows.filter((row) => isSingleRole(row.title));
  const windowDays = options.windowDays ?? 180;
  const maxGapDays = options.maxGapDays ?? 45;
  const since = now.getTime() - windowDays * DAY;
  const out: LinkedInRepost[] = [];
  const pairedLater = new Set<string>();
  const groups = new Map<string, LinkedInRepostRow[]>();
  for (const row of rows) {
    const key = repostKey(row.title);
    if (!key) continue;
    const id = `${row.companyDomain}\u0000${key}`;
    groups.set(id, [...(groups.get(id) || []), row]);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt));
    const used = new Set<string>();
    for (const later of sorted) {
      if (Date.parse(later.firstSeenAt) < since) continue;
      const earlier = sorted.find((old) => old.jobId !== later.jobId && !used.has(old.jobId) && old.firstSeenAt < later.firstSeenAt &&
        (!placeKey(old.location) || !placeKey(later.location) || placeKey(old.location) === placeKey(later.location)) &&
        days(old.lastSeenAt, later.firstSeenAt) <= maxGapDays);
      if (!earlier) continue;
      used.add(earlier.jobId);
      pairedLater.add(later.jobId);
      out.push({
        kind: "new_id", companyDomain: later.companyDomain, title: later.title, jobId: later.jobId, url: later.url,
        seenAt: later.firstSeenAt, postedOn: later.postedOn, previousJobId: earlier.jobId, previousUrl: earlier.url,
        gapDays: Math.round(days(earlier.lastSeenAt, later.firstSeenAt)), alsoFlagged: Boolean(later.reposted),
      });
    }
  }
  for (const row of rows) {
    if (!row.reposted || pairedLater.has(row.jobId) || Date.parse(row.firstSeenAt) < since) continue;
    out.push({ kind: "flagged", companyDomain: row.companyDomain, title: row.title, jobId: row.jobId, url: row.url, seenAt: row.firstSeenAt, postedOn: row.postedOn });
  }
  return out.sort((a, b) => b.seenAt.localeCompare(a.seenAt));
}
