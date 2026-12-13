import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { detectFromRenderedPage, pickCareersLink } from "../lib/headless-detect";
import { HEADLESS_SCHEMA_STATEMENTS } from "../lib/headless-schema-sql";

const page = (over: Partial<Parameters<typeof detectFromRenderedPage>[0]>) =>
  detectFromRenderedPage({ requests: [], hrefs: [], html: "<html></html>", pageUrl: "https://acme.io/careers", ...over });

test("Ashby embed script request is detected", () => {
  const result = page({ requests: ["https://acme.io/app.js", "https://jobs.ashbyhq.com/acme/embed?version=2"] });
  assert.deepEqual(result.detections.map((d) => [d.provider, d.boardId]), [["ashby", "acme"]]);
  assert.equal(result.basis, "embed");
});

test("Ashby non-user GraphQL call maps to the org board", () => {
  const result = page({ requests: ["https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobBoardWithTeams&organizationHostedJobsPageName=acme"] });
  assert.deepEqual(result.detections.map((d) => d.boardId), ["acme"]);
});

test("Greenhouse embed iframe is detected", () => {
  const result = page({ requests: ["https://boards.greenhouse.io/embed/job_board?for=acmeinc"] });
  assert.deepEqual(result.detections.map((d) => [d.provider, d.boardId]), [["greenhouse", "acmeinc"]]);
});

test("Greenhouse boards-api and Lever/Workable/SmartRecruiters API calls map to boards", () => {
  const result = page({ requests: ["https://api.lever.co/v0/postings/acme?mode=json"] });
  assert.deepEqual(result.detections.map((d) => [d.provider, d.boardId]), [["lever", "acme"]]);
  assert.equal(page({ requests: ["https://boards-api.greenhouse.io/v1/boards/acme/jobs"] }).detections[0].boardId, "acme");
  assert.equal(page({ requests: ["https://apply.workable.com/api/v3/accounts/acme/jobs"] }).detections[0].boardId, "acme");
  assert.equal(page({ requests: ["https://api.smartrecruiters.com/v1/companies/Acme/postings"] }).detections[0].boardId, "Acme");
});

test("generic API paths never become a board id", () => {
  const result = page({ requests: ["https://apply.workable.com/api/v1/other", "https://jobs.ashbyhq.com/api/foo", "https://jobs.lever.co/embed"] });
  assert.deepEqual(result.detections, []);
  assert.equal(result.basis, "none");
});

test("one embed outranks a stray footer link; competing anchors stay ambiguous", () => {
  const embedded = page({
    requests: ["https://jobs.ashbyhq.com/acme/embed"],
    hrefs: ["https://jobs.lever.co/other-co"],
  });
  assert.deepEqual(embedded.detections.map((d) => d.boardId), ["acme"]);
  const anchors = page({ hrefs: ["https://jobs.lever.co/a", "https://boards.greenhouse.io/b"] });
  assert.equal(anchors.detections.length, 2);
  assert.equal(anchors.basis, "any");
});

test("inline-script ATS URLs in rendered HTML count", () => {
  const result = page({ html: `<script>window.x="https://jobs.lever.co/acme/abc"</script>` });
  assert.deepEqual(result.detections.map((d) => d.provider), ["lever"]);
});

test("JSON-LD JobPosting in the rendered DOM is a structured candidate", () => {
  const html = `<html><body><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "JobPosting",
    identifier: { "@type": "PropertyValue", value: "REQ-42" },
    title: "Senior Platform Engineer",
    description: "<p>Build reliable systems for a distributed product team.</p>",
    hiringOrganization: { "@type": "Organization", name: "Example", sameAs: "https://example.com/" },
    jobLocationType: "TELECOMMUTE",
    applicantLocationRequirements: { "@type": "Country", address: { addressCountry: "US" } },
    employmentType: "FULL_TIME", datePosted: "2026-07-29", validThrough: "2099-01-01T00:00:00Z",
    url: "https://example.com/careers/req-42",
  })}</script><a class="apply-button" href="https://example.com/careers/req-42/apply">Apply now</a></body></html>`;
  const result = page({ html, pageUrl: "https://example.com/careers/req-42" });
  assert.equal(result.detections.length, 0);
  assert.equal(result.structured?.jobCount, 1);
});

test("careers link picker prefers an on-site careers link and ATS links, ignores off-site noise", () => {
  const anchors = [
    { href: "https://acme.io/about", text: "About" },
    { href: "https://twitter.com/jobs", text: "Jobs" },
    { href: "https://acme.io/company/careers", text: "Careers" },
  ];
  assert.equal(pickCareersLink(anchors, "https://acme.io/"), "https://acme.io/company/careers");
  assert.equal(
    pickCareersLink([...anchors, { href: "https://jobs.ashbyhq.com/acme", text: "We're hiring" }], "https://acme.io/"),
    "https://jobs.ashbyhq.com/acme"
  );
  assert.equal(pickCareersLink([{ href: "https://acme.io/about", text: "About" }], "https://acme.io/"), null);
});

test("headless migration matches the lazy schema", async () => {
  const migration = await readFile("drizzle/0016_headless_discovery.sql", "utf8");
  const squash = (value: string) => value.replace(/--.*$/gm, "").replace(/\s+/g, " ").replace(/;/g, "").trim();
  assert.equal(squash(migration), squash(HEADLESS_SCHEMA_STATEMENTS.join(" ")));
});
