import assert from "node:assert/strict";
import test from "node:test";
import { checkCompany, findReposts, repostKey, repostReport, type RepostJob } from "../lib/radar/reposts";

const now = new Date("2026-12-13T00:00:00Z");
const job = (id: string, title: string, firstSeenAt: string, closedAt: string | null = null, domain = "acme.com"): RepostJob => ({
  id, companyDomain: domain, title, status: closedAt ? "verified_closed" : "verified_open", firstSeenAt, closedAt, url: `https://jobs.example/${id}`,
});

test("repostKey keeps seniority and team, drops place tails", () => {
  assert.equal(repostKey("Senior Software Engineer (Remote, US)"), "senior software engineer");
  assert.equal(repostKey("Account Executive - New York, NY"), "account executive");
  assert.equal(repostKey("Account Executive (NYC)"), repostKey("Account Executive (Toronto)"));
  assert.notEqual(repostKey("Senior Engineer"), repostKey("Staff Engineer"));
  assert.notEqual(repostKey("Engineer (Backend)"), repostKey("Engineer (Frontend)"));
  assert.notEqual(repostKey("Engineer - Platform"), repostKey("Engineer - Data"));
  assert.equal(repostKey("ML Engineer (AI)"), "ml engineer ai");
});

test("new posting id after a close counts once per closed role", () => {
  const jobs = [
    job("a", "Founding Engineer", "2026-08-01T00:00:00Z", "2026-10-01T00:00:00Z"),
    job("b", "Founding Engineer", "2026-10-10T00:00:00Z"),
    job("c", "Founding Engineer", "2026-10-12T00:00:00Z"),
    job("d", "Designer", "2026-08-01T00:00:00Z", "2026-09-01T00:00:00Z"),
    job("e", "Designer", "2026-11-30T00:00:00Z"),
  ];
  const { findings } = findReposts(jobs, [], now);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "new_id");
  assert.equal(findings[0].gapDays, 9);
});

test("same posting reopened counts, short blips are noise", () => {
  const jobs = [job("a", "PM", "2026-09-01T00:00:00Z")];
  const events = [
    { jobId: "a", changeType: "job_opened", occurredAt: "2026-09-01T00:00:00Z" },
    { jobId: "a", changeType: "job_closed", occurredAt: "2026-09-20T00:00:00Z" },
    { jobId: "a", changeType: "job_opened", occurredAt: "2026-09-20T12:00:00Z" },
    { jobId: "a", changeType: "job_closed", occurredAt: "2026-10-01T00:00:00Z" },
    { jobId: "a", changeType: "job_opened", occurredAt: "2026-10-20T00:00:00Z" },
  ];
  const { findings, blips } = findReposts(jobs, events, now);
  assert.equal(blips, 1);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "same_id_reopen");
});

test("flat headcount with reposts is flagged; growth clears it", () => {
  const jobs = [
    job("a", "SDR", "2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z"), job("b", "SDR", "2026-08-10T00:00:00Z", "2026-09-10T00:00:00Z"),
    job("c", "SDR", "2026-09-20T00:00:00Z"), job("d", "AE", "2026-09-01T00:00:00Z"), job("e", "CSM", "2026-09-01T00:00:00Z"),
  ];
  const { findings } = findReposts(jobs, [], now);
  const flat = checkCompany({ companyDomain: "acme.com", jobs, findings, blips: 0, now,
    headcount: [{ companyDomain: "acme.com", observedOn: "2026-07-01", employeeCount: 40 }, { companyDomain: "acme.com", observedOn: "2026-12-01", employeeCount: 40 }] });
  assert.equal(flat.verdict, "reposting_while_flat");
  const growing = checkCompany({ companyDomain: "acme.com", jobs, findings, blips: 0, now,
    headcount: [{ companyDomain: "acme.com", observedOn: "2026-07-01", employeeCount: 40 }, { companyDomain: "acme.com", observedOn: "2026-12-01", employeeCount: 48 }] });
  assert.equal(growing.verdict, "consistent");
  const none = checkCompany({ companyDomain: "acme.com", jobs, findings, blips: 0, now, headcount: [] });
  assert.equal(none.verdict, "needs_headcount");
});

test("multi-location duplicates count as one role", () => {
  const jobs = [job("a", "AE (NYC)", "2026-11-01T00:00:00Z"), job("b", "AE (SF)", "2026-11-01T00:00:00Z"), job("c", "AE (Toronto)", "2026-11-01T00:00:00Z")];
  const report = repostReport(jobs, [], [], now);
  assert.equal(report.companies[0].openPostings, 3);
  assert.equal(report.companies[0].distinctOpenRoles, 1);
});
