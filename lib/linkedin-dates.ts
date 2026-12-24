/**
 * LinkedIn listing dates, from rows we already store (linkedin_postings).
 *
 * LinkedIn job ids only grow, so a job created before another one has a
 * smaller id. A card's "posted" date can be reset later (a sync from the
 * careers page or a repost), but it can never be earlier than the day the
 * job was created. So for job id X:
 *
 *   created(X) <= min(posted date of every card with id >= X)
 *
 * That minimum is a proven "listed by" date. It needs no paid call and no
 * guess. The anchors below are cards seen on 22 Dec 2026 (one-time test,
 * $0.0015); stored rows add more anchors each week.
 */
import { repostKey } from "./radar/reposts";

export type LinkedInAnchor = { jobId: string; postedOn: string };

export const LINKEDIN_ID_ANCHORS: LinkedInAnchor[] = [
  { jobId: "4339409367", postedOn: "2025-11-28" },
  { jobId: "4417439286", postedOn: "2026-05-21" },
  { jobId: "4458534505", postedOn: "2026-08-24" },
  { jobId: "4459109099", postedOn: "2026-08-26" },
  { jobId: "4464126673", postedOn: "2026-09-09" },
  { jobId: "4464803352", postedOn: "2026-09-10" },
  { jobId: "4471690850", postedOn: "2026-09-24" },
  { jobId: "4487528769", postedOn: "2026-11-04" },
  { jobId: "4489451995", postedOn: "2026-11-10" },
  { jobId: "4499081357", postedOn: "2026-12-09" },
  { jobId: "4504026323", postedOn: "2026-12-21" },
];

const numericId = (jobId: string) => (/^\d{6,15}$/.test(jobId) ? BigInt(jobId) : null);

/** Earliest posted date among anchors with an id at or above jobId. */
export function linkedInListedBy(jobId: string, anchors: LinkedInAnchor[]): string | null {
  const id = numericId(jobId);
  if (id === null) return null;
  let best: string | null = null;
  for (const anchor of anchors) {
    const other = numericId(anchor.jobId);
    if (other === null || other < id || !/^\d{4}-\d{2}-\d{2}$/.test(anchor.postedOn)) continue;
    if (best === null || anchor.postedOn < best) best = anchor.postedOn;
  }
  return best;
}

export type LinkedInCard = { jobId: string; title: string; location: string; postedOn: string | null; url: string };

const city = (location: string) => location.toLowerCase().split(",")[0].replace(/[^a-z ]/g, "").trim();
const broad = (location: string) => /^(united states|usa|us|remote|canada|north america)?$/i.test(city(location));

/**
 * The LinkedIn card for one of our jobs: same company (caller filters), same
 * role after place words are removed, and the same city. A card or job with
 * only a country matches only when it is the single card for that role.
 */
export function matchLinkedInCard(job: { title: string; location: string }, cards: LinkedInCard[]): LinkedInCard | null {
  const key = repostKey(job.title);
  if (!key) return null;
  const same = cards.filter((card) => repostKey(card.title) === key);
  const byCity = same.filter((card) => !broad(card.location) && !broad(job.location) && city(card.location) === city(job.location));
  if (byCity.length === 1) return byCity[0];
  if (byCity.length > 1) return null;
  return same.length === 1 && (broad(same[0].location) || broad(job.location)) ? same[0] : null;
}
