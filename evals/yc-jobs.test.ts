import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canonicalEndpoint,
  detectAtsCandidatesFromHtml,
  fetchCanonicalBoard,
  normalizeProvider,
} from "../lib/ats-adapters";
import { probeCanonicalSource } from "../lib/canonical-source-discovery";
import { resolveCanonicalSourceResult } from "../lib/canonical-discovery-attempt";
import { parseYcJobsPage, readYcPagesInTests } from "../lib/yc-jobs";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/yc/${name}`, import.meta.url), "utf8");
const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

function ycFetcher(page: string | null, robots = "User-agent: *\nAllow: /", requested: string[] = []) {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requested.push(url.href);
    if (url.pathname === "/robots.txt") return html(robots);
    if (url.hostname.endsWith("ycombinator.com") && url.pathname === "/companies/acme/jobs") {
      return page === null ? html("Not found", 404) : html(page);
    }
    return html("Not found", 404);
  }) as typeof fetch;
}

readYcPagesInTests();

test("yc data-page JSON is parsed by shape and normalized like other providers", async () => {
  const parsed = parseYcJobsPage(fixture("jobs-data-page.html"), "acme");
  assert.equal(parsed.complete, true);
  assert.equal(parsed.source, "data-page");
  assert.equal(parsed.jobs.length, 3);
  const board = await fetchCanonicalBoard("yc", "acme", ycFetcher(fixture("jobs-data-page.html")));
  // The London role is not US-eligible; the other two are.
  assert.deepEqual(board.jobs.map((job) => job.externalId), ["abc123", "def456"]);
  const [backend, growth] = board.jobs;
  assert.equal(backend.title, "Founding Backend Engineer");
  assert.equal(backend.canonicalUrl, "https://www.ycombinator.com/companies/acme/jobs/abc123-founding-backend-engineer");
  assert.equal(backend.roleFamily, "Engineering");
  assert.equal(backend.location, "San Francisco, CA, US");
  assert.equal(backend.employmentType, "Full-time");
  assert.equal(backend.compensation, "$150K - $220K + 0.5% - 1.5% equity");
  assert.equal(backend.publishedAt, "2026-11-20T10:00:00.000Z");
  assert.equal(backend.remoteStatus, "On-site (inferred)");
  assert.equal(growth.remoteStatus, "Remote");
  assert.equal(growth.publishedAt, null);
  assert.deepEqual(board.observedJobs?.map((job) => job.externalId), ["abc123", "def456"]);
  assert.equal(normalizeProvider("yc", { jobs: parsed.jobs }).length, 2);
  assert.equal(canonicalEndpoint("yc", "acme"), "https://www.ycombinator.com/companies/acme/jobs");
});

test("yc anchor fallback uses link text when no JSON is present", () => {
  const parsed = parseYcJobsPage(fixture("jobs-anchors.html"), "acme");
  assert.equal(parsed.complete, true);
  assert.equal(parsed.source, "anchors");
  assert.deepEqual(parsed.jobs.map((job) => [job.id, job.title]), [
    ["zzz111", "Product Designer"],
    ["yyy222", "Account Executive"],
  ]);
  assert.equal(parsed.jobs[0].url, "https://www.ycombinator.com/companies/acme/jobs/zzz111-product-designer");
});

test("yc JSON-LD JobPosting is accepted", () => {
  const ld = JSON.stringify({
    "@context": "https://schema.org", "@type": "JobPosting", title: "Designer",
    url: "https://www.ycombinator.com/companies/acme/jobs/jld999-designer",
    datePosted: "2026-12-01",
    jobLocation: { address: { addressLocality: "New York", addressRegion: "NY", addressCountry: "US" } },
  });
  const parsed = parseYcJobsPage(
    `<html><script type="application/ld+json">${ld}</script></html>`, "acme"
  );
  assert.equal(parsed.source, "json-ld");
  assert.equal(parsed.jobs[0].id, "jld999");
  assert.equal(parsed.jobs[0].location, "New York, NY, US");
});

test("yc empty page is complete only when data-page clearly has an empty jobs array", async () => {
  const empty = parseYcJobsPage(fixture("jobs-empty.html"), "acme");
  assert.equal(empty.complete, true);
  assert.equal(empty.jobs.length, 0);
  const board = await fetchCanonicalBoard("yc", "acme", ycFetcher(fixture("jobs-empty.html")));
  assert.equal(board.complete, true);
  assert.equal(board.jobs.length, 0);

  const unrecognized = parseYcJobsPage(fixture("jobs-unrecognized.html"), "acme");
  assert.equal(unrecognized.complete, false);
  assert.equal(parseYcJobsPage("<html><body>Please log in</body></html>", "acme").complete, false);
  await assert.rejects(
    fetchCanonicalBoard("yc", "acme", ycFetcher(fixture("jobs-unrecognized.html"))),
    /incomplete payload/
  );
  // An empty array contradicted by job links must not close jobs.
  const contradicted = fixture("jobs-empty.html").replace(
    "</body>", '<a href="/companies/acme/jobs/abc123-x">X</a></body>'
  );
  assert.equal(parseYcJobsPage(contradicted, "acme").complete, false);
  // An empty array for some other company is not evidence about this one.
  assert.equal(parseYcJobsPage(fixture("jobs-empty.html"), "other").complete, false);
});

test("yc fetch respects robots.txt and surfaces HTTP errors", async () => {
  const requested: string[] = [];
  await assert.rejects(
    fetchCanonicalBoard("yc", "acme", ycFetcher(
      fixture("jobs-data-page.html"), "User-agent: *\nDisallow: /companies/", requested
    )),
    /robots_policy_disallows_discovery/
  );
  assert.ok(!requested.some((url) => url.endsWith("/companies/acme/jobs")));
  await assert.rejects(
    fetchCanonicalBoard("yc", "acme", ycFetcher(null)),
    /returned 404/
  );
});

test("yc detection from homepage links, and a real ATS wins over a YC link", () => {
  const yc = detectAtsCandidatesFromHtml(
    '<a href="https://www.ycombinator.com/companies/Acme/jobs">Jobs</a>' +
    '<a href="https://www.workatastartup.com/companies/acme">WaaS</a>' +
    '<a href="https://www.ycombinator.com/companies/acme">Profile</a>',
    "https://acme.example/"
  );
  assert.deepEqual(yc, [{
    provider: "yc", boardId: "acme", careersUrl: "https://www.ycombinator.com/companies/acme/jobs",
  }]);
  assert.deepEqual(
    detectAtsCandidatesFromHtml('<a href="https://www.ycombinator.com/companies/acme">Backed by YC</a>', "https://acme.example/"),
    []
  );
});

test("probe prefers a real ATS board over a YC jobs link", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") return html("User-agent: *\nAllow: /");
    if (url.hostname === "acme.example" && url.pathname === "/") {
      return html('<a href="https://jobs.lever.co/acme">Jobs</a><a href="https://www.ycombinator.com/companies/acme/jobs">YC</a>');
    }
    return html("nope", 404);
  }) as typeof fetch;
  const probe = await probeCanonicalSource("https://acme.example/", {
    fetcher, includeStructured: false, maxPages: 2,
  });
  assert.equal(probe.detectionStatus, "single");
  assert.equal(probe.detection?.provider, "lever");
  const onlyYc = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") return html("User-agent: *\nAllow: /");
    if (url.pathname === "/") {
      return html('<a href="https://www.workatastartup.com/companies/acme">Jobs</a>');
    }
    return html("nope", 404);
  }) as typeof fetch;
  const yc = await probeCanonicalSource("https://acme.example/", {
    fetcher: onlyYc, includeStructured: false, maxPages: 2,
  });
  assert.equal(yc.detection?.provider, "yc");
});

test("YC-directory companies fall back to the YC jobs page only when nothing else is found", async () => {
  const candidate = { websiteUrl: "https://acme.example/", normalizedDomain: "acme.example", companyName: "Acme" };
  const base = ycFetcher(fixture("jobs-data-page.html"));
  // acme.example and every ATS probe 404; only the YC page exists.
  const withYc = await resolveCanonicalSourceResult(candidate, base, [], ["acme"]);
  assert.deepEqual(withYc.detection, {
    provider: "yc", boardId: "acme", careersUrl: "https://www.ycombinator.com/companies/acme/jobs",
  });
  // No YC evidence: no candidate.
  const without = await resolveCanonicalSourceResult(candidate, base, [], []);
  assert.equal(without.detection, null);
  // YC page with zero jobs does not become a candidate.
  const empty = await resolveCanonicalSourceResult(
    candidate, ycFetcher(fixture("jobs-empty.html")), [], ["acme"]
  );
  assert.equal(empty.detection, null);
});
