import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { jobSummary, jobType, skillsNamed } from "../lib/job-facts";

test("skills are the tools that the posting names, once each and in its order", () => {
  assert.deepEqual(
    skillsNamed("<p>You write Python and TypeScript, run Postgres on AWS and k8s, and know C++, C# or Java. Python is a must.</p>"),
    ["Python", "TypeScript", "PostgreSQL", "AWS", "Kubernetes", "C++", "C#", "Java"]
  );
  assert.deepEqual(skillsNamed("React Native or React.js, node js, Next.js"), ["React Native", "React", "Node.js", "Next.js"]);
  assert.deepEqual(skillsNamed(null), []);
});

test("ordinary words, addresses and the company's own product are not skills", () => {
  assert.deepEqual(skillsNamed("Excellent people who react fast and excel. No rust. Mail jobs@figma.com or see example.com/python."), []);
  assert.deepEqual(skillsNamed("At Figma we use Figma and Jira.", "Figma"), ["Jira"]);
});

test("the summary uses our facts and no sentence of the employer", () => {
  const job = {
    title: "Data Engineer", location: "Austin, TX", remoteStatus: "On-site (inferred)", employmentType: "FULL_TIME",
    compensation: "$140K–$175K", visaSponsorship: "not_offered" as const, workEligibility: "not_stated" as const, minYearsExperience: 4,
  };
  assert.equal(jobSummary(job, ["SQL", "dbt"]),
    "Data Engineer, Austin, TX (on-site). Full-time. Pay: $140K–$175K. Asks for 4+ years of experience. Visa sponsorship: not offered. The posting names SQL, dbt.");
  assert.equal(jobSummary({ title: "Designer", location: "Remote (US)", remoteStatus: "Remote", employmentType: "See posting", compensation: "See posting" }),
    "Designer, Remote (US). Pay is not stated.");
});

test("job types have one name", () => {
  assert.deepEqual(["FullTime", "FULL_TIME", "Part-time", "INTERN", "CONTRACTOR", "See posting", "CONTRACTOR, FULL_TIME"].map(jobType),
    ["Full-time", "Full-time", "Part-time", "Internship", "Contract", null, "CONTRACTOR, FULL TIME"]);
});

test("every job that data.ts gives goes through publicJob, which drops the employer's text", async () => {
  const data = await readFile("lib/data.ts", "utf8");
  const reads = data.match(/SELECT \$\{jobColumns\} FROM jobs/g) || [];
  assert.equal(reads.length, 5, "a new read of jobColumns must go through publicJob; then change this number");
  assert.match(data, /function publicJob[\s\S]{0,300}description: null/);
  assert.equal((data.match(/publicJob\(/g) || []).length, 5, "the function and its four uses");
  for (const file of ["app/api/mcp/route.ts", "app/job/[id]/page.tsx", "app/exports/jobs.jsonl/route.ts", "app/api/v1/jobs/[id]/route.ts"]) {
    assert.doesNotMatch(await readFile(file, "utf8"), /job\.description\b/);
  }
});
