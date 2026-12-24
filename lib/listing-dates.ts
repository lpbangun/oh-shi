/**
 * Listing dates shown as plain facts, with no score.
 *
 * - firstListedAt: the earliest date we can prove the job was listed. This is
 *   the employer's own first publish date (Greenhouse first_published, Ashby
 *   and Lever publish dates) or the day we first saw it, whichever is earlier.
 * - shownAsNewAt: the last date the careers page updated the listing, when it
 *   is at least SHOWN_AS_NEW_MIN_DAYS after firstListedAt. Job sites such as
 *   LinkedIn copy this date as "posted", so an old job can look new.
 *
 * An update can be an automatic sync, a small edit or a person reposting the
 * job. It is not proof that the job is fake, so the page states the dates and
 * nothing more.
 */
export const SHOWN_AS_NEW_MIN_DAYS = 30;

const DAY = 86_400_000;

export type ListingDateInput = {
  firstSeenAt: string;
  publishedAt?: string | null;
  sourceUpdatedAt?: string | null;
  /** The matched LinkedIn card: its "posted" date and the proven "listed by" date from its id. */
  linkedin?: { postedOn: string | null; listedBy: string | null; url: string } | null;
};

export type ListingDates = {
  firstListedAt: string | null;
  /** "careers_page" when the employer's publish date is the earliest proof, else "first_seen". */
  firstListedBasis: "careers_page" | "first_seen" | "linkedin" | null;
  shownAsNewAt: string | null;
  /** Whole days from firstListedAt to shownAsNewAt. */
  shownAsNewAfterDays: number | null;
  /** LinkedIn's "posted" date, when it is 30+ days after firstListedAt. */
  linkedinShownAsNewAt: string | null;
  linkedinUrl: string | null;
};

const time = (value: string | null | undefined) => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function listingDates(job: ListingDateInput): ListingDates {
  const published = time(job.publishedAt);
  const seen = time(job.firstSeenAt);
  const updated = time(job.sourceUpdatedAt);
  let first: number | null = null;
  let basis: ListingDates["firstListedBasis"] = null;
  if (published !== null && (seen === null || published <= seen)) {
    first = published;
    basis = "careers_page";
  } else if (seen !== null) {
    first = seen;
    basis = "first_seen";
  }
  const listedBy = time(job.linkedin?.listedBy);
  if (listedBy !== null && (first === null || listedBy < first)) {
    first = listedBy;
    basis = "linkedin";
  }
  const gap = first !== null && updated !== null ? Math.floor((updated - first) / DAY) : null;
  const shown = gap !== null && gap >= SHOWN_AS_NEW_MIN_DAYS;
  const liPosted = time(job.linkedin?.postedOn);
  const liShown = first !== null && liPosted !== null && Math.floor((liPosted - first) / DAY) >= SHOWN_AS_NEW_MIN_DAYS;
  return {
    firstListedAt: first === null ? null : new Date(first).toISOString(),
    firstListedBasis: basis,
    shownAsNewAt: shown ? new Date(updated as number).toISOString() : null,
    shownAsNewAfterDays: shown ? gap : null,
    linkedinShownAsNewAt: liShown ? new Date(liPosted as number).toISOString() : null,
    linkedinUrl: job.linkedin?.url ?? null,
  };
}
