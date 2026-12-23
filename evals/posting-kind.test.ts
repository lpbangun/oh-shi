import assert from "node:assert/strict";
import test from "node:test";
import { buildJobSearchSql, parseJobSearch } from "../lib/job-search";
import { postingKind } from "../lib/posting-kind";
import { findReposts, type RepostJob } from "../lib/radar/reposts";
import { nextRoleOf } from "../lib/radar/next-roles";

// Titles seen on live boards, 23 Dec 2026.
const OPEN = [
  "General Application", "Open Application", "Create your own role", "Create Your Role", "Create your own",
  "Propose your own role", "Bring Your Own Role", "Pitch Your Own Role", "Pitch Us on a Role (Remote)",
  "Don't see a role for you? Feel free to apply directly here!", "Don’t see what you’re looking for?",
  "Not seeing a role that fits you? (San Francisco, CA)", "Can't find a role for you? Submit a general application.",
  "Couldn't find the right opportunity?", "A Job Not Listed Here", "General Interest", "General / Opportunistic Application",
  "Join Our Talent Pool!", "Kivo Health Talent Community", "Future Opportunities at CoLab", "Open Resume Submission",
  "General Submissions, for any job not currently listed", "Open Role", "Looking for another scientific role?",
];
const POOL = [
  "Software Engineer - Future Openings", "Future Opportunities: Franchise Sales", "Sales Talent Community",
  "Customs Specialist - Join Our Talent Community", "General Expression of Interest: Operations",
  "Neurologist (Evergreen)", "Have a Mechanical Engineering Background? Let's Connect", "Software Engineer- General Interest",
];
const ROLE = [
  "General Counsel", "Associate General Counsel, AI Products", "General Manager, Biotech", "Talent Community Manager",
  "HR Generalist", "Research Engineer (General)", "Claims Handler - General", "Former & Future Founders",
  "Future AI Founder", "Senior ML & CV Engineer, Object Detection", "Open Roles Coordinator", "Neurology Physician, General Outpatient",
  "Software Engineer - Pipelines", "Founding Engineer - AI infra & Data Pipeline",
];

test("open applications, role pools and real roles are told apart by title", () => {
  for (const title of OPEN) assert.equal(postingKind(title), "open_application", title);
  for (const title of POOL) assert.equal(postingKind(title), "role_pool", title);
  for (const title of ROLE) assert.equal(postingKind(title), "role", title);
  assert.equal(postingKind(""), "role");
});

test("open applications are never a repost or a forecast role", () => {
  const now = new Date("2026-12-23T00:00:00Z");
  const job = (id: string, title: string, firstSeenAt: string, closedAt: string | null): RepostJob => ({
    id, companyDomain: "acme.com", title, status: closedAt ? "verified_closed" : "verified_open", firstSeenAt, closedAt, url: `https://jobs.example/${id}`,
  });
  const jobs = [
    job("a", "General Application", "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z"),
    job("b", "General Application", "2026-11-03T00:00:00Z", null),
  ];
  assert.equal(findReposts(jobs, [], now).findings.length, 0);
  assert.equal(nextRoleOf("Create your own role"), null);
});

test("posting_kind filter: the postings list asks for real roles, 'pitch' for the rest", () => {
  const plan = (kind: string) => buildJobSearchSql(parseJobSearch(new URLSearchParams({ posting_kind: kind })), "jobs.id");
  assert.match(plan("role").countSql, /jobs\.posting_kind = \?/);
  assert.deepEqual(plan("role").bindings.slice(-1), ["role"]);
  assert.match(plan("pitch").countSql, /jobs\.posting_kind IN \('open_application', 'role_pool'\)/);
  assert.doesNotMatch(buildJobSearchSql(parseJobSearch(new URLSearchParams()), "jobs.id").countSql, /posting_kind/);
  assert.throws(() => parseJobSearch(new URLSearchParams({ posting_kind: "ghost" })), /posting_kind must be one of/);
});
