import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { describeRequirements, readJobRequirements, REQUIREMENTS_VERSION } from "../lib/job-requirements";
import { buildJobSearchSql, JobSearchError, parseJobSearch, resolveExcludedCompanies } from "../lib/job-search";
import { compactJob, radarTools, type McpHandlers } from "../lib/radar/mcp";
import { backfillJobRequirements } from "../lib/requirements-backfill";

const visa = (text: string) => readJobRequirements(text).visaSponsorship;
const eligibility = (text: string) => readJobRequirements(text).workEligibility;
const years = (text: string) => readJobRequirements(text).minYears;

test("visa sponsorship: offered, refused, limited or not stated", () => {
  for (const text of ["We sponsor visas for strong candidates.", "Benefits: - Relocation and visa sponsorship support", "Sponsorship available.", "<p>SENIOR ENGINEER (VISA SPONSORSHIP)</p>"]) {
    assert.equal(visa(text), "offered", text);
  }
  for (const text of ["We are unable to sponsor visas at this time.", "Applicants must be authorized to work in the US without the need for visa sponsorship.", "Sponsorship Sponsorship not available. Compensation and benefits"]) {
    assert.equal(visa(text), "not_offered", text);
  }
  for (const text of ["We help with relocation and support H-1B transfers.", "We are unable to sponsor new H1B visas. However, we can support H1B transfers."]) {
    assert.equal(visa(text), "limited", text);
  }
  for (const text of ["", "Own event sponsorship packages.", "Build executive sponsorship at key accounts.", "Will you now or in the future require visa sponsorship?", "We welcome everyone."]) {
    assert.equal(visa(text), null, text);
  }
});

test("citizenship: a wish or an equal-opportunity line is not a rule", () => {
  assert.equal(eligibility("This role is limited to U.S. citizens. Some positions may also require a security clearance."), "us_citizens_only");
  assert.equal(eligibility("- You hold U.S. citizenship PREFERRED QUALIFICATIONS - Sales experience"), "us_citizens_only");
  assert.equal(eligibility("- Must be able to obtain a Secret clearance Preferred Qualifications - Passion"), "us_citizens_only");
  assert.equal(eligibility("Applicants must be U.S. persons as defined by ITAR."), "us_persons_only");
  assert.equal(eligibility("Applicant must be a U.S. citizen, lawful permanent resident, refugee, or be eligible to obtain the required authorizations from the U.S. Department of State."), "us_persons_or_licence");
  for (const text of ["Security clearance preferred.", "Nice to have - An active security clearance", "This role may require a U.S. security clearance.", "We do not discriminate on citizenship or national origin.", "Manage customs clearance."]) {
    assert.equal(eligibility(text), null, text);
  }
});

test("years of experience: the highest floor that is required", () => {
  assert.equal(years("- 5+ years of software engineering, including 2+ years managing people"), 5);
  assert.equal(years("- 3–5 years in a closing sales role"), 3);
  assert.equal(years("- 12+ years of experience in spacecraft design, OR 8+ years of experience in mission areas"), 8);
  assert.equal(years("- Minimum three years of experience"), 3);
  assert.equal(years("Requirements - 2+ years of sales experience Preferred Qualifications - 6+ years of sales experience"), 2);
  for (const text of ["Options vest over 4 years.", "We are at least 2 years ahead of anyone else.", "Founded 10 years ago.", "Strong communication."]) {
    assert.equal(years(text), null, text);
  }
});

test("a posting that says no experience is needed reads 0", () => {
  for (const text of [
    "No experience required.",
    "No experience necessary.",
    "No experience needed.",
    "No prior experience required.",
    "No previous sales experience necessary.",
    "Experience is not required.",
    "Prior experience not required.",
    "No previous work experience required.",
    "No professional experience required.",
    "No work experience necessary.",
    "No sales experience required.",
    "No relevant experience required.",
    "No formal experience required.",
    "No direct experience required.",
    "No experience is needed.",
    "Sales experience is not required.",
    "We train you: no experience needed!",
    "A role where experience is not required, we train you.",
    "Entry level. Degree or previous experience not required.",
  ]) assert.equal(years(text), 0, text);
  for (const text of [
    "No crypto experience needed.",
    "No Kubernetes experience required.",
    "Experience with Salesforce is not required.",
    "No management experience necessary.",
    "No experience required to use our product.",
    "No experience required to install the app.",
    "No experience required to operate the machine.",
    "No experience needed with Kubernetes.",
    "Enterprise sales experience is not required.",
    "Nice to have\nNo experience required.",
    "Preferred qualifications: no management experience necessary.",
    "Options vest over 4 years.",
    "We are at least 2 years ahead of anyone else.",
    "Founded 10 years ago.",
    "Strong communication.",
    "Previous management experience is not required.",
    "Experience with Salesforce is not required for this role.",
  ]) assert.equal(years(text), null, text);
  assert.equal(years("No experience required. 2+ years of sales experience."), 2);
});

test("a missing rule reads 'not stated', and an unread posting says so", () => {
  assert.deepEqual(describeRequirements({ visaSponsorship: "not_stated", workEligibility: "not_stated", minYearsExperience: null }),
    { visa_sponsorship: "not stated", citizenship_rule: "not stated", min_years_experience: "not stated" });
  assert.equal(describeRequirements({ visaSponsorship: "not_checked", workEligibility: "not_checked" }).min_years_experience, "not checked yet");
  assert.equal(describeRequirements({ visaSponsorship: "not_offered", minYearsExperience: 0 }).min_years_experience, 0);
  const job = compactJob({ id: "j", title: "T", location: "NY", remoteStatus: "Hybrid", compensation: "", canonicalUrl: "u", firstSeenAt: "2026-12-22", publishedAt: "2026-12-10T12:00:00.000Z" }, Date.parse("2026-12-22T13:00:00.000Z"));
  assert.equal(job.posted_days_ago, 12);
});

test("filters keep 'not stated' jobs, and the backfill writes each row once", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "requirements" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  const rows: Array<[id: string, company: string, posted: string | null, text: string]> = [
    ["yes", "Acme", "2026-12-01", "We sponsor visas. 2+ years of sales experience."],
    ["no", "Acme", "2026-12-03", "We cannot sponsor visas."],
    ["citizen", "Orbit", "2026-12-02", "Must be a U.S. citizen. 8+ years of engineering experience."],
    ["silent", "Orbit", null, "A nice job."],
    ["licence", "Orbit", "2026-12-04", "Applicant must be a U.S. citizen, green card holder, or be eligible to obtain the required authorizations."],
  ];
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, name TEXT, hiring_score INT)"),
    db.prepare("INSERT INTO companies VALUES ('Acme','Acme',1),('Orbit','Orbit',1)"),
    db.prepare("CREATE TABLE jobs (id TEXT, company_id TEXT, title TEXT, posting_kind TEXT AS ('role'), status TEXT, first_seen_at TEXT, published_at TEXT, description TEXT, visa_sponsorship TEXT, work_eligibility TEXT, min_years REAL, requirements_version INTEGER NOT NULL DEFAULT 0)"),
    ...rows.map(([id, company, posted, text]) => db.prepare("INSERT INTO jobs (id, company_id, title, status, first_seen_at, published_at, description) VALUES (?, ?, 'T', 'verified_open', '2026-12-22', ?, ?)").bind(id, company, posted, text)),
  ]);
  const find = async (query: Record<string, string>, excluded: string[] = []) => {
    const plan = buildJobSearchSql(parseJobSearch(new URLSearchParams(query)), "jobs.id", [], excluded);
    return (await db.prepare(plan.dataSql).bind(...plan.bindings, 20, 0).all<{ id: string }>()).results.map((row) => row.id);
  };
  assert.deepEqual(await find({ visa: "not_stated" }), [], "an unread posting is not 'not stated'");
  assert.deepEqual(await backfillJobRequirements(db, "", 3), { read: 3, stated: 3, next_after: "no" });
  assert.deepEqual(await backfillJobRequirements(db, "no", 3), { read: 2, stated: 1, next_after: null });
  assert.equal((await backfillJobRequirements(db, "", 10)).read, 0);

  assert.deepEqual(await find({ visa: "offered" }), ["yes"]);
  assert.deepEqual((await find({ visa: "not_stated" })).sort(), ["citizen", "licence", "silent"]);
  assert.deepEqual((await find({ hide_no_sponsorship: "true" })).sort(), ["citizen", "licence", "silent", "yes"]);
  assert.deepEqual((await find({ hide_us_persons_only: "true" })).sort(), ["licence", "no", "silent", "yes"]);
  assert.deepEqual((await find({ max_years: "3" })).sort(), ["licence", "no", "silent", "yes"]);
  assert.deepEqual((await find({}, ["Acme"])).sort(), ["citizen", "licence", "silent"]);
  assert.deepEqual(await find({ sort: "posted" }), ["licence", "no", "citizen", "yes", "silent"]);
});

test("rules version 2 reads old jobs again and stores a stated 0", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "requirements-version" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE jobs (id TEXT, description TEXT, visa_sponsorship TEXT, work_eligibility TEXT, min_years REAL, requirements_version INTEGER NOT NULL DEFAULT 0)"),
    db.prepare("INSERT INTO jobs (id, description, requirements_version) VALUES ('old', 'No experience required.', 1)"),
  ]);
  assert.equal(REQUIREMENTS_VERSION, 2);
  assert.deepEqual(await backfillJobRequirements(db, "", 10), { read: 1, stated: 1, next_after: null });
  assert.deepEqual(await db.prepare("SELECT min_years, requirements_version FROM jobs WHERE id='old'").first(),
    { min_years: 0, requirements_version: 2 });
});

test("the caller's rules are read from the request, and bad values are refused", async () => {
  const query = parseJobSearch(new URLSearchParams({ q: "account executive with visa sponsorship", exclude_companies: "Acme, Inc., orbit.com,orbit.com" }));
  assert.equal(query.visa, "offered");
  assert.equal(query.q, "account executive");
  assert.equal(query.warnings.length, 1);
  assert.throws(() => parseJobSearch(new URLSearchParams("visa=maybe")), JobSearchError);
  assert.throws(() => parseJobSearch(new URLSearchParams("max_years=three")), JobSearchError);
  assert.throws(() => parseJobSearch(new URLSearchParams("hide_no_sponsorship=yes")), JobSearchError);
  assert.throws(() => parseJobSearch(new URLSearchParams({ exclude_companies: Array.from({ length: 201 }, (_, i) => `c${i}`).join(",") })), JobSearchError);
  const companies = [{ id: "1", name: "Acme, Inc.", slug: "acme", domain: "acme.com" }, { id: "2", name: "Orbit", slug: "orbit", domain: "orbit.com" }];
  assert.deepEqual(resolveExcludedCompanies(["ACME", "https://www.orbit.com/jobs", "Nobody"], companies), { ids: ["1", "2"], unknown: ["Nobody"] });

  let sent = "";
  const tools = radarTools({ searchJobs: async (params: URLSearchParams) => { sent = params.toString(); return {}; } } as unknown as McpHandlers);
  await tools.find((tool) => tool.name === "search_jobs")!.run({ hide_no_sponsorship: true, max_years: 0, exclude_companies: ["Acme", "Orbit"] });
  assert.equal(sent, "hide_no_sponsorship=true&max_years=0&exclude_companies=Acme%2COrbit&limit=30");
});
