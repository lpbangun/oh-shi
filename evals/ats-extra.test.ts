import assert from "node:assert/strict";
import test from "node:test";
import {
  extraCareersUrl,
  extraDetectionFromUrl,
  extraEndpoint,
  parseExtraBoard,
  type ExtraAtsProvider,
} from "../lib/ats-extra";

const providers = ["gem", "rippling", "breezy", "bamboohr"] as const satisfies readonly ExtraAtsProvider[];

test("extra endpoints and careers links follow each provider's board URL", () => {
  assert.equal(extraEndpoint("gem", "fablewick"), "https://api.gem.com/job_board/v0/fablewick/job_posts/");
  assert.equal(extraEndpoint("rippling", "fablewick"), "https://api.rippling.com/platform/api/ats/v1/board/fablewick/jobs");
  assert.equal(extraEndpoint("breezy", "fablewick"), "https://fablewick.breezy.hr/json");
  assert.equal(extraEndpoint("bamboohr", "fablewick"), "https://fablewick.bamboohr.com/careers/list");

  assert.equal(extraCareersUrl("gem", "fablewick"), "https://jobs.gem.com/fablewick");
  assert.equal(extraCareersUrl("rippling", "fablewick"), "https://ats.rippling.com/fablewick/jobs");
  assert.equal(extraCareersUrl("breezy", "fablewick"), "https://fablewick.breezy.hr/");
  assert.equal(extraCareersUrl("bamboohr", "fablewick"), "https://fablewick.bamboohr.com/careers");
});

test("extra endpoints refuse a bad board id", () => {
  const messages: Record<ExtraAtsProvider, RegExp> = {
    gem: /Invalid Gem board ID\./,
    rippling: /Invalid Rippling board ID\./,
    breezy: /Invalid Breezy board ID\./,
    bamboohr: /Invalid BambooHR board ID\./,
  };
  for (const provider of providers) {
    assert.throws(() => extraEndpoint(provider, "bad board/id"), messages[provider], provider);
  }
  assert.throws(() => extraEndpoint("breezy", "fable_wick"), messages.breezy);
  assert.throws(() => extraEndpoint("bamboohr", "fable.wick"), messages.bamboohr);
});

test("extra board links on careers pages and iframes resolve to provider board ids", () => {
  const cases: Array<[string, { provider: ExtraAtsProvider; boardId: string }]> = [
    ["https://jobs.gem.com/fablewick/role-1", { provider: "gem", boardId: "fablewick" }],
    ["https://api.gem.com/job_board/v0/fablewick/job_posts/", { provider: "gem", boardId: "fablewick" }],
    ["https://ats.rippling.com/fablewick/jobs/role-1", { provider: "rippling", boardId: "fablewick" }],
    ["https://api.rippling.com/platform/api/ats/v1/board/fablewick/jobs", { provider: "rippling", boardId: "fablewick" }],
    ["https://fablewick.breezy.hr/p/role-1", { provider: "breezy", boardId: "fablewick" }],
    ["https://fablewick.bamboohr.com/jobs/role-1", { provider: "bamboohr", boardId: "fablewick" }],
  ];
  for (const [link, expected] of cases) {
    assert.deepEqual(extraDetectionFromUrl(new URL(link)), expected, link);
  }
});

test("a language segment before a Rippling board id is ignored", () => {
  for (const link of [
    "https://ats.rippling.com/fr-CA/fablewick/jobs",
    "https://ats.rippling.com/de-DE/fablewick/jobs/role-2",
  ]) {
    assert.deepEqual(
      extraDetectionFromUrl(new URL(link)),
      { provider: "rippling", boardId: "fablewick" },
      link
    );
  }
});

test("hosts that are not a board are not detected as extra providers", () => {
  for (const link of [
    "https://www.breezy.hr/p/role-1",
    "https://app.bamboohr.com/careers",
    "https://api.bamboohr.com/careers",
    "https://api.breezy.hr/board/fablewick",
    "https://fablewick.bamboohr.com/about",
  ]) {
    assert.equal(extraDetectionFromUrl(new URL(link)), null, link);
  }
});

const gemJob = {
  id: "g-101",
  title: "Platform Engineer",
  absolute_url: "https://jobs.gem.com/fablewick/g-101",
  location: { name: "Austin, TX", country: "United States" },
  departments: [{ name: "Engineering" }, { name: "Platform" }],
  employment_type: "Full-time",
  first_published_at: "2026-11-02T08:00:00Z",
  content_plain: "Build reliable services.",
};

const ripplingJob = {
  uuid: "r-201",
  name: "Staff Engineer",
  url: "https://ats.rippling.com/fablewick/jobs/r-201",
  department: { label: "Engineering" },
  workLocation: { label: "Remote (United States)" },
  employmentType: { label: "Full-time" },
  createdOn: "2026-10-15",
  description: "Own the data platform.",
};

const breezyJob = {
  id: "b-301",
  friendly_id: "b-301-backend",
  name: "Backend Engineer",
  url: "https://fablewick.breezy.hr/p/b-301-backend",
  published_date: "2026-12-01T00:00:00Z",
  type: { name: "Full-Time" },
  location: { name: "Mapleford, ON", country: { id: "CA", name: "Canada" }, is_remote: true },
  department: "Engineering",
  salary: "CA$140,000",
  description: "Design APIs.",
};

const bambooJob = {
  id: 401,
  jobOpeningName: "Data Analyst",
  departmentLabel: "Data",
  employmentStatusLabel: "Full-Time",
  location: { city: "Harborview", state: "Ontario" },
  atsLocation: { city: "Harborview", state: "Ontario", country: "Canada" },
  isRemote: false,
  locationType: "0",
};

test("parseExtraBoard reads a normal payload for each provider", () => {
  assert.deepEqual(parseExtraBoard("gem", "fablewick", { job_posts: [gemJob] }), [{
    externalId: "g-101",
    title: "Platform Engineer",
    department: "Engineering, Platform",
    location: "Austin, TX",
    remote: false,
    employmentType: "Full-time",
    compensation: "",
    url: "https://jobs.gem.com/fablewick/g-101",
    publishedAt: "2026-11-02T08:00:00Z",
    description: "Build reliable services.",
    country: "US",
  }]);

  assert.deepEqual(parseExtraBoard("rippling", "fablewick", [ripplingJob]), [{
    externalId: "r-201",
    title: "Staff Engineer",
    department: "Engineering",
    location: "Remote (United States)",
    remote: true,
    employmentType: "Full-time",
    compensation: "",
    url: "https://ats.rippling.com/fablewick/jobs/r-201",
    publishedAt: "2026-10-15",
    description: "Own the data platform.",
  }]);

  assert.deepEqual(parseExtraBoard("breezy", "fablewick", [breezyJob]), [{
    externalId: "b-301",
    title: "Backend Engineer",
    department: "Engineering",
    location: "Mapleford, ON",
    remote: true,
    employmentType: "Full-Time",
    compensation: "CA$140,000",
    url: "https://fablewick.breezy.hr/p/b-301-backend",
    publishedAt: "2026-12-01T00:00:00Z",
    description: "Design APIs.",
    country: "CA",
  }]);

  assert.deepEqual(parseExtraBoard("bamboohr", "fablewick", { result: [bambooJob] }), [{
    externalId: "401",
    title: "Data Analyst",
    department: "Data",
    location: "Harborview, Ontario, Canada",
    remote: false,
    employmentType: "Full-Time",
    compensation: "",
    url: "https://fablewick.bamboohr.com/careers/401",
    publishedAt: null,
    description: "",
    country: "CA",
  }]);
});

test("parseExtraBoard accepts empty boards and refuses payloads of the wrong shape", () => {
  assert.deepEqual(parseExtraBoard("gem", "fablewick", { job_posts: [] }), []);
  assert.deepEqual(parseExtraBoard("rippling", "fablewick", { jobs: [] }), []);
  assert.deepEqual(parseExtraBoard("breezy", "fablewick", []), []);
  assert.deepEqual(parseExtraBoard("bamboohr", "fablewick", { result: [] }), []);

  const wrongShapes: Array<[ExtraAtsProvider, unknown]> = [
    ["gem", { job_posts: { id: "g-101" } }],
    ["rippling", { results: { jobs: [] } }],
    ["breezy", { jobs: "not-a-list" }],
    ["bamboohr", { result: "not-a-list" }],
  ];
  for (const [provider, payload] of wrongShapes) {
    assert.equal(parseExtraBoard(provider, "fablewick", payload), null, provider);
  }
});

test("parseExtraBoard refuses the whole snapshot when one record is unreadable", () => {
  assert.equal(parseExtraBoard("gem", "fablewick", {
    job_posts: [gemJob, { id: "g-broken" }],
  }), null);
  assert.equal(parseExtraBoard("rippling", "fablewick", [
    ripplingJob,
    { uuid: "r-broken", name: "" },
  ]), null);
  assert.equal(parseExtraBoard("breezy", "fablewick", [
    breezyJob,
    { id: "b-broken" },
  ]), null);
  assert.equal(parseExtraBoard("bamboohr", "fablewick", {
    result: [bambooJob, { id: "broken" }],
  }), null);
});

test("a posting listed once per location is kept once with its places joined", () => {
  const jobs = parseExtraBoard("gem", "fablewick", {
    job_posts: [
      { id: "g-555", title: "Solutions Engineer", location: { name: "Austin, TX" } },
      { id: "g-555", title: "Solutions Engineer", location: { city: "Toronto", state: "ON", country: "Canada" } },
    ],
  });
  assert.equal(jobs?.length, 1);
  assert.equal(jobs?.[0].location, "Austin, TX; Toronto, ON, Canada");
  assert.equal(jobs?.[0].country, "CA");
  assert.equal(jobs?.[0].url, "https://jobs.gem.com/fablewick/g-555");
});
