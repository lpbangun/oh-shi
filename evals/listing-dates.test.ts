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
  assert.deepEqual(Object.keys(dates).sort(), ["firstListedAt", "firstListedBasis", "shownAsNewAfterDays", "shownAsNewAt"]);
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
