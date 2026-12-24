import assert from "node:assert/strict";
import test from "node:test";
import { normalizeGreenhouse } from "../lib/ats-adapters";
import { listingDates } from "../lib/listing-dates";

test("Greenhouse keeps first_published as the post date and updated_at apart", () => {
  const [job] = normalizeGreenhouse({ jobs: [{
    id: 4330437283, title: "Enterprise Account Executive", location: { name: "San Francisco, CA" },
    absolute_url: "https://job-boards.greenhouse.io/flexport/jobs/1",
    first_published: "2025-11-11T05:38:27-05:00", updated_at: "2026-12-07T10:19:30-05:00",
  }] });
  assert.equal(job.publishedAt, "2025-11-11T10:38:27.000Z");
  assert.equal(job.updatedAt, "2026-12-07T15:19:30.000Z");
});

test("Greenhouse without first_published falls back to updated_at", () => {
  const [job] = normalizeGreenhouse({ jobs: [{
    id: 2, title: "Product Manager", location: { name: "New York, NY" },
    absolute_url: "https://boards.greenhouse.io/acme/jobs/2", updated_at: "2026-07-02T00:00:00Z",
  }] });
  assert.equal(job.publishedAt, "2026-07-02T00:00:00.000Z");
});

test("an update 30+ days after the first listing is shown as new, with no score", () => {
  const dates = listingDates({
    firstSeenAt: "2026-12-20T00:00:00Z",
    publishedAt: "2026-06-25T14:50:08Z",
    sourceUpdatedAt: "2026-12-15T15:19:30Z",
  });
  assert.equal(dates.firstListedAt, "2026-06-25T14:50:08.000Z");
  assert.equal(dates.firstListedBasis, "careers_page");
  assert.equal(dates.shownAsNewAt, "2026-12-15T15:19:30.000Z");
  assert.equal(dates.shownAsNewAfterDays, 173);
  assert.deepEqual(Object.keys(dates).sort(), ["firstListedAt", "firstListedBasis", "linkedinShownAsNewAt", "linkedinUrl", "shownAsNewAfterDays", "shownAsNewAt"]);
});

test("a small gap or a missing update date shows nothing", () => {
  assert.equal(listingDates({ firstSeenAt: "2026-12-01T00:00:00Z", publishedAt: "2026-11-20T00:00:00Z",
    sourceUpdatedAt: "2026-12-10T00:00:00Z" }).shownAsNewAt, null);
  assert.equal(listingDates({ firstSeenAt: "2026-12-01T00:00:00Z", publishedAt: null }).shownAsNewAt, null);
});

test("we saw it before the careers page date: our first sighting wins", () => {
  const dates = listingDates({ firstSeenAt: "2026-08-01T00:00:00Z", publishedAt: "2026-12-01T00:00:00Z",
    sourceUpdatedAt: "2026-12-01T00:00:00Z" });
  assert.equal(dates.firstListedBasis, "first_seen");
  assert.equal(dates.firstListedAt, "2026-08-01T00:00:00.000Z");
  assert.equal(dates.shownAsNewAfterDays, 122);
});

test("LinkedIn id gives a proven 'listed by' date: the earliest post date of any later id", async () => {
  const { linkedInListedBy, LINKEDIN_ID_ANCHORS } = await import("../lib/linkedin-dates");
  // Ramp Partner Development Representative: LinkedIn shows 4 Dec, the id is from before 21 May.
  assert.equal(linkedInListedBy("4387483965", LINKEDIN_ID_ANCHORS), "2026-05-21");
  assert.equal(linkedInListedBy("4387483965", [...LINKEDIN_ID_ANCHORS, { jobId: "4390000000", postedOn: "2026-03-20" }]), "2026-03-20");
  // A newer id than every anchor proves nothing.
  assert.equal(linkedInListedBy("4600000000", LINKEDIN_ID_ANCHORS), null);
  assert.equal(linkedInListedBy("not-a-number", LINKEDIN_ID_ANCHORS), null);
});

test("LinkedIn card matches our job by role and city only", async () => {
  const { matchLinkedInCard } = await import("../lib/linkedin-dates");
  const cards = [
    { jobId: "1", title: "Enterprise Account Executive", location: "Chicago, IL", postedOn: "2026-12-17", url: "https://www.linkedin.com/jobs/view/1/" },
    { jobId: "2", title: "Enterprise Account Executive", location: "Austin, TX", postedOn: "2026-12-09", url: "https://www.linkedin.com/jobs/view/2/" },
    { jobId: "3", title: "Staff Software Engineer", location: "United States", postedOn: "2026-12-15", url: "https://www.linkedin.com/jobs/view/3/" },
  ];
  assert.equal(matchLinkedInCard({ title: "Enterprise Account Executive", location: "Austin, Texas, United States" }, cards)?.jobId, "2");
  assert.equal(matchLinkedInCard({ title: "Enterprise Account Executive", location: "Remote" }, cards), null);
  assert.equal(matchLinkedInCard({ title: "Staff Software Engineer (Remote, US)", location: "Remote - US" }, cards)?.jobId, "3");
  assert.equal(matchLinkedInCard({ title: "Product Designer", location: "Chicago, IL" }, cards), null);
});

test("LinkedIn dates: older id moves first listed earlier, and the reset LinkedIn date is shown", () => {
  const dates = listingDates({
    firstSeenAt: "2026-11-01T00:00:00Z",
    publishedAt: "2026-09-30T00:00:00Z",
    sourceUpdatedAt: "2026-09-30T00:00:00Z",
    linkedin: { postedOn: "2026-12-04", listedBy: "2026-05-21", url: "https://www.linkedin.com/jobs/view/4387483965/" },
  });
  assert.equal(dates.firstListedBasis, "linkedin");
  assert.equal(dates.firstListedAt, "2026-05-21T00:00:00.000Z");
  // The careers page date (30 Sep) is itself a reset, 132 days after the LinkedIn proof.
  assert.equal(dates.shownAsNewAt, "2026-09-30T00:00:00.000Z");
  assert.equal(dates.shownAsNewAfterDays, 132);
  assert.equal(dates.linkedinShownAsNewAt, "2026-12-04T00:00:00.000Z");
});
