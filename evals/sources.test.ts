import { readYcPagesInTests } from "../lib/yc-jobs";
import assert from "node:assert/strict";
import test from "node:test";
import { detectAtsCandidatesFromHtml, detectAtsCandidatesFromLinks, fetchCanonicalBoard, isCompleteProviderPayload, normalizeProvider } from "../lib/ats-adapters";
import { aliasSlugCandidates, payloadMentionsDomain, probeAtsBySlug } from "../lib/ats-slug-probe";
import { boardLinksForCompany, hnHiringAdapter } from "../lib/sources/adapters";
import { enabledAdapters, resolveCompany, type SourceAdapter, type SourceContext } from "../lib/sources/registry";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = () => new Response("nope", { status: 404, headers: { "content-type": "text/plain" } });

const context = (fetcher: typeof fetch, env: Record<string, string> = {}): SourceContext => ({
  fetcher, env, spend: { usd: 0, capUsd: 0.01 },
});

// ---------------------------------------------------------------- new ATS feeds

readYcPagesInTests();

test("Gem, Rippling, Breezy and BambooHR links are detected as boards", () => {
  const found = detectAtsCandidatesFromLinks([
    "https://jobs.gem.com/acme",
    "https://ats.rippling.com/acme-robotics/jobs",
    "https://ats.rippling.com/en-GB/beta/jobs/123",
    "https://api.rippling.com/platform/api/ats/v1/board/gamma/jobs",
    "https://delta.breezy.hr/p/abc-engineer",
    "https://epsilon.bamboohr.com/careers/12",
    "https://www.bamboohr.com/careers",
    "https://app.breezy.hr/signin",
  ]).map((item) => `${item.provider}:${item.boardId}`);
  assert.deepEqual(found.sort(), [
    "bamboohr:epsilon", "breezy:delta", "gem:acme", "rippling:acme-robotics", "rippling:beta", "rippling:gamma",
  ]);
});

test("embedded Rippling and Gem boards inside inline JS are found on career pages", () => {
  const html = `<script>window.board = "https://ats.rippling.com/acme/jobs"; fetch('https://jobs.gem.com/acme')</script>`;
  const found = detectAtsCandidatesFromHtml(html, "https://acme.com/careers").map((item) => `${item.provider}:${item.boardId}`);
  assert.deepEqual(found, ["gem:acme", "rippling:acme"]);
});

test("Breezy feed normalizes US jobs and refuses a shape it cannot read", () => {
  const payload = [{
    id: "b1", friendly_id: "b1-engineer", name: "Backend Engineer", url: "https://delta.breezy.hr/p/b1-engineer",
    published_date: "2026-12-01T00:00:00Z", type: { name: "Full-Time" },
    location: { name: "Austin, TX", country: { id: "US", name: "United States" }, is_remote: false },
    department: "Engineering",
  }];
  assert.equal(isCompleteProviderPayload("breezy", payload), true);
  const jobs = normalizeProvider("breezy", payload, "delta");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, "Backend Engineer");
  assert.equal(isCompleteProviderPayload("breezy", [{ unexpected: true }]), false);
  assert.equal(isCompleteProviderPayload("breezy", { message: "not found" }), false);
});

test("BambooHR, Rippling and Gem feeds normalize their public list shapes", () => {
  const bamboo = { result: [{ id: "12", jobOpeningName: "Account Executive", departmentLabel: "Sales",
    employmentStatusLabel: "Full-Time", location: { city: "Denver", state: "Colorado" },
    atsLocation: { country: "United States", state: "Colorado", city: "Denver" }, isRemote: null }] };
  const bambooJobs = normalizeProvider("bamboohr", bamboo, "epsilon");
  assert.equal(bambooJobs[0]?.canonicalUrl, "https://epsilon.bamboohr.com/careers/12");

  const rippling = [{ uuid: "r-1", name: "Staff Engineer", url: "https://ats.rippling.com/acme/jobs/r-1",
    department: { label: "Engineering" }, workLocation: { label: "Remote (United States)" } }];
  assert.equal(isCompleteProviderPayload("rippling", rippling), true);
  assert.equal(normalizeProvider("rippling", rippling, "acme")[0]?.title, "Staff Engineer");

  const gem = { job_posts: [{ id: "g-1", title: "Designer", absolute_url: "https://jobs.gem.com/acme/g-1",
    location: { name: "New York, NY, United States" }, departments: [{ name: "Design" }], first_published_at: "2026-11-01" }] };
  assert.equal(isCompleteProviderPayload("gem", gem), true);
  assert.equal(normalizeProvider("gem", gem, "acme")[0]?.canonicalUrl, "https://jobs.gem.com/acme/g-1");
});

test("fetchCanonicalBoard reads a Rippling board through the generic JSON path", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    assert.equal(String(input), "https://api.rippling.com/platform/api/ats/v1/board/acme/jobs");
    return json([{ uuid: "r-1", name: "Engineer", url: "https://ats.rippling.com/acme/jobs/r-1", workLocation: { label: "San Francisco, CA, US" } }]);
  }) as typeof fetch;
  const board = await fetchCanonicalBoard("rippling", "acme", fetcher);
  assert.equal(board.jobs.length, 1);
});

test("BambooHR account pages for expired, suspended or unknown accounts count as a gone board", async () => {
  const responseAt = (finalUrl: string, status = 200) => Object.defineProperty(
    new Response("<!DOCTYPE html>", { status, headers: { "content-type": "text/html" } }),
    "url", { value: finalUrl }
  );
  const cases: Array<[string, number, RegExp]> = [
    ["https://fablewick.bamboohr.com/settings/account/expired.php", 200, /account expired/],
    ["https://fablewick.bamboohr.com/settings/account/suspended", 401, /account suspended/],
    ["https://www.bamboohr.com/", 200, /account not found/],
  ];
  for (const [url, status, message] of cases) {
    await assert.rejects(
      fetchCanonicalBoard("bamboohr", "fablewick", (async () => responseAt(url, status)) as typeof fetch),
      message, url
    );
  }
});

test("BambooHR login, maintenance, plain errors, other HTML and network faults are not gone boards", async () => {
  const responseAt = (finalUrl: string, status = 200, body = "<html>not a board</html>") => Object.defineProperty(
    new Response(body, { status, headers: { "content-type": "text/html" } }),
    "url", { value: finalUrl }
  );
  const boardUrl = "https://fablewick.bamboohr.com/careers/list";
  const cases: Array<[string, typeof fetch, RegExp]> = [
    ["plain 401", (async () => responseAt(boardUrl, 401, "")) as typeof fetch, /returned 401/],
    ["plain 403", (async () => responseAt(boardUrl, 403, "")) as typeof fetch, /returned 403/],
    ["rate limit", (async () => responseAt(boardUrl, 429, "")) as typeof fetch, /returned 429/],
    ["login page", (async () => responseAt("https://fablewick.bamboohr.com/login.php", 200, "<html>Sign in</html>")) as typeof fetch, /JSON/],
    ["maintenance page", (async () => responseAt("https://fablewick.bamboohr.com/maintenance", 503)) as typeof fetch, /returned 503/],
    ["other HTML", (async () => responseAt(boardUrl, 200, "<html>Not the board</html>")) as typeof fetch, /JSON/],
    ["network fault", (async () => { throw new TypeError("network down"); }) as typeof fetch, /network down/],
  ];
  for (const [name, fetcher, expected] of cases) {
    await assert.rejects(fetchCanonicalBoard("bamboohr", "fablewick", fetcher), (error: unknown) => {
      assert.ok(error instanceof Error, name);
      assert.match(error.message, expected, name);
      assert.doesNotMatch(error.message, /account (?:expired|suspended|not found)| returned (?:404|410)$/, name);
      return true;
    });
  }
});

// ---------------------------------------------------------------- slug aliases

test("alias slugs strip marketing prefixes and suffixes and use the company name", () => {
  assert.deepEqual(aliasSlugCandidates("getacme.com", "Acme Robotics Inc."), ["acme", "acmerobotics", "acme-robotics"]);
  assert.deepEqual(aliasSlugCandidates("acmehq.ai", "Acme"), ["acme"]);
  assert.deepEqual(aliasSlugCandidates("acme.com", "Acme"), []);
});

test("postings that name the employer's domain confirm an alias slug", () => {
  assert.equal(payloadMentionsDomain({ d: "Apply at https://www.acme.com/about" }, "acme.com"), true);
  assert.equal(payloadMentionsDomain({ d: "notacme.com" }, "acme.com"), false);
  assert.equal(payloadMentionsDomain({ d: "acme.company" }, "acme.com"), false);
});

test("an Ashby alias slug activates only when Ashby's org website is the company's domain", async () => {
  const board = { jobs: [{ id: "a1", title: "Engineer", jobUrl: "https://jobs.ashbyhq.com/acme/a1" }] };
  const make = (website: string) => (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("posting-api/job-board/acme")) return json(board);
    if (url.includes("non-user-graphql")) return json({ data: { organization: { name: "Acme", publicWebsite: website } } });
    return notFound();
  }) as typeof fetch;
  const hit = await probeAtsBySlug("getacme.com", "Acme", { fetcher: make("https://www.getacme.com") });
  assert.deepEqual(hit && { provider: hit.provider, boardId: hit.boardId, confirmedBy: hit.confirmedBy },
    { provider: "ashby", boardId: "acme", confirmedBy: "board_website" });
  assert.equal(await probeAtsBySlug("getacme.com", "Acme", { fetcher: make("https://acme.io") }), null);
  assert.equal(await probeAtsBySlug("getacme.com", "Acme", { fetcher: make("https://www.getacme.com"), aliases: false }), null);
});

test("the slug probe stops at its request budget", async () => {
  let calls = 0;
  const fetcher = (async () => { calls += 1; return notFound(); }) as typeof fetch;
  assert.equal(await probeAtsBySlug("acme.com", "Acme Robotics", { fetcher, maxRequests: 5 }), null);
  // robots.txt lookups are cached per host, so board requests dominate.
  assert.ok(calls <= 12, `calls=${calls}`);
});

// ---------------------------------------------------------------- registry

test("third-party links count only when the board resembles the company", () => {
  const company = { name: "Acme Robotics", domain: "acmerobotics.com", websiteUrl: "https://acmerobotics.com/" };
  assert.deepEqual(boardLinksForCompany([
    "https://jobs.ashbyhq.com/acmerobotics/123",
    "https://jobs.lever.co/othercorp",
    "https://ats.rippling.com/acme/jobs",
    "https://acmerobotics.breezy.hr/p/1",
  ], company), [
    "https://jobs.ashbyhq.com/acmerobotics/123",
    "https://ats.rippling.com/acme/jobs",
    "https://acmerobotics.breezy.hr/p/1",
  ]);
});

test("HN adapter keeps board links from hiring-thread posts only", async () => {
  const fetcher = (async () => json({ hits: [
    { story_title: "Ask HN: Who is hiring? (December 2026)", comment_text: "Acme | NYC | <a href=\"https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;acme\">apply</a>" },
    { story_title: "Show HN: something", comment_text: "https://jobs.lever.co/acme" },
  ] })) as typeof fetch;
  const finding = await hnHiringAdapter.find({ name: "Acme", domain: "acme.com", websiteUrl: "https://acme.com/" }, context(fetcher));
  assert.deepEqual(finding.evidenceUrls, ["https://jobs.ashbyhq.com/acme"]);
});

const fakeAdapter = (id: string, evidence: string[], tier: "free" | "paid" = "free", cost = 0): SourceAdapter => ({
  id, version: "t", label: id, tier, estCostUsd: cost, runtime: "any", canaries: [],
  find: async () => ({ evidenceUrls: evidence, costUsd: cost, requests: 1 }),
});

test("resolveCompany verifies evidence, stops at the first board, and records who found it", async () => {
  const fetcher = (async (input: string | URL | Request) => String(input).includes("api.lever.co/v0/postings/acme")
    ? json([{ id: "l1", text: "Engineer", hostedUrl: "https://jobs.lever.co/acme/l1", categories: { location: "Boston, MA, United States" }, country: "US" }])
    : notFound()) as typeof fetch;
  const company = { name: "Acme", domain: "acme.com", websiteUrl: "https://acme.com/" };
  const result = await resolveCompany(company, [
    fakeAdapter("empty", []),
    fakeAdapter("dead-board", ["https://jobs.ashbyhq.com/acme"]),
    fakeAdapter("lever", ["https://jobs.lever.co/acme"]),
    fakeAdapter("never", ["https://jobs.lever.co/acme"]),
  ], context(fetcher));
  assert.equal(result.foundBy, "lever");
  assert.equal(result.board?.provider, "lever");
  assert.deepEqual(result.runs.map((run) => run.adapter), ["empty", "dead-board", "lever"]);
  assert.match(result.runs[1].note, /ashby:acme/);
});

test("paid adapters are off by default and respect the run budget", async () => {
  const paid = fakeAdapter("paid", [], "paid", 0.004);
  assert.deepEqual(enabledAdapters([fakeAdapter("free", []), paid], {}, "any").map((item) => item.id), ["free"]);
  assert.deepEqual(enabledAdapters([fakeAdapter("free", []), paid], { SOURCE_PAID: "1", SOURCE_ADAPTERS_OFF: "free" }, "any").map((item) => item.id), ["paid"]);
  const ctx = context((async () => notFound()) as typeof fetch);
  const company = { name: "Acme", domain: "acme.com", websiteUrl: "https://acme.com/" };
  await resolveCompany(company, [paid], ctx);
  await resolveCompany(company, [paid], ctx);
  const third = await resolveCompany(company, [paid], ctx);
  assert.equal(ctx.spend.usd, 0.008);
  assert.match(third.runs[0].note, /budget/);
});

test("a zero-job board on one ATS does not hide the real board on another", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("boards-api.greenhouse.io/v1/boards/ramp/jobs")) return json({ jobs: [] });
    if (url.endsWith("boards-api.greenhouse.io/v1/boards/ramp")) return json({ name: "Ramp" });
    if (url.includes("posting-api/job-board/ramp")) {
      return json({ jobs: [{ id: "a1", title: "Engineer", jobUrl: "https://jobs.ashbyhq.com/ramp/a1", location: "New York, NY, United States", isRemote: false }] });
    }
    return notFound();
  }) as typeof fetch;
  const hit = await probeAtsBySlug("ramp.com", "Ramp", { fetcher });
  assert.equal(hit?.provider, "ashby");
});

test("Rippling boards that repeat a posting per location are merged, not refused", () => {
  const rows = [
    { uuid: "r-1", name: "Engineer", url: "https://ats.rippling.com/acme/jobs/r-1", workLocation: { label: "Austin, TX, US" } },
    { uuid: "r-1", name: "Engineer", url: "https://ats.rippling.com/acme/jobs/r-1", workLocation: { label: "Remote (Canada)" } },
  ];
  const jobs = normalizeProvider("rippling", rows, "acme");
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].location, /Austin.*Canada/);
});

// ---------------------------------------------------------------- YC 429 pacing

test("a YC 429 pauses all YC fetches, then the page is retried and verified", async () => {
  const { readFileSync } = await import("node:fs");
  const { YC_PACE, resetYcPacer, verifyDetections, failedOnRateLimit } = await import("../lib/sources/registry");
  const saved = { ...YC_PACE };
  Object.assign(YC_PACE, { baseMs: 1, maxMs: 4, pauseMs: 30, tries: 5 });
  resetYcPacer();
  try {
    const page = readFileSync("evals/fixtures/yc/jobs-data-page.html", "utf8");
    const calls: number[] = [];
    let left = 2;
    const fetcher = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/robots.txt")) return notFound();
      calls.push(Date.now());
      if (left-- > 0) return new Response("slow down", { status: 429, headers: { "content-type": "text/plain" } });
      return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const result = await verifyDetections([{ provider: "yc", boardId: "acme", careersUrl: "https://www.ycombinator.com/companies/acme/jobs" } as never], fetcher);
    assert.ok(result.board, result.error || "no board");
    assert.equal(calls.length, 3);
    assert.ok(calls[calls.length - 1] - calls[0] >= 55, "two 429s must pause at least two pause windows");

    left = 99;
    const failed = await verifyDetections([{ provider: "yc", boardId: "acme", careersUrl: "x" } as never], fetcher);
    assert.match(failed.error || "", /HTTP 429/);
    const run = { adapter: "yc-jobs", ms: 0, costUsd: 0, requests: 0, evidence: [], detections: [], verified: null, structuredUrl: null, note: failed.error!, error: null };
    assert.equal(failedOnRateLimit({ company: {} as never, foundBy: null, board: null, evidenceUrls: [], structuredUrl: null, runs: [run] }), true);
    assert.equal(failedOnRateLimit({ company: {} as never, foundBy: null, board: null, evidenceUrls: [], structuredUrl: null, runs: [{ ...run, note: "no slug matched" }] }), false);
  } finally {
    Object.assign(YC_PACE, saved);
    resetYcPacer();
  }
});

