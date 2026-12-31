import assert from "node:assert/strict";
import test from "node:test";
import { buildJobSearchSql, JOB_SEARCH_PARAMETERS, parseJobSearch } from "../lib/job-search";
import { radarTools, type McpHandlers } from "../lib/radar/mcp";
import { postingKind } from "../lib/posting-kind";
import { findLinkedInReposts, type LinkedInRepostRow } from "../lib/radar/reposts";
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
  "Introduce Yourself", "Submitting for a General Internship Application", "Future Engineering Opportunities",
];
const POOL = [
  "Software Engineer - Future Openings", "Future Opportunities: Franchise Sales", "Sales Talent Community",
  "Customs Specialist - Join Our Talent Community", "General Expression of Interest: Operations",
  "Neurologist (Evergreen)", "Have a Mechanical Engineering Background? Let's Connect", "Software Engineer- General Interest",
  "General Consideration - Product Design",
];
const ROLE = [
  "General Counsel", "Associate General Counsel, AI Products", "General Manager, Biotech", "Talent Community Manager",
  "HR Generalist", "Research Engineer (General)", "Claims Handler - General", "Former & Future Founders",
  "Future AI Founder", "Senior ML & CV Engineer, Object Detection", "Open Roles Coordinator", "Neurology Physician, General Outpatient",
  "Software Engineer - Pipelines", "Founding Engineer - AI infra & Data Pipeline",
  "Account Executive, Gig Economy", "Per Diem is expanding and looking for a Next.js experience developer", "Freelancer Marketplace Lead",
];

const ON_CALL = [
  "Freelance Video Producer", "Physician (Per Diem, 1099), Blueberry Pediatrics", "Pharmacist (PRN)", "SDR, 1099 Contract Role",
  "Per Diem Veterinarian - Boston", "Occupational Therapist - Hybrid - Contract/1099", "Senior Paid Media Strategist (Freelance)",
];

test("open applications, role pools and real roles are told apart by title", () => {
  for (const title of OPEN) assert.equal(postingKind(title), "open_application", title);
  for (const title of POOL) assert.equal(postingKind(title), "role_pool", title);
  for (const title of ROLE) assert.equal(postingKind(title), "role", title);
  for (const title of ON_CALL) assert.equal(postingKind(title), "on_call", title);
  assert.equal(postingKind(""), "role");
});

test("open applications are never a repost or a forecast role", () => {
  const now = new Date("2026-12-23T00:00:00Z");
  const row = (jobId: string, title: string, firstSeenAt: string, lastSeenAt: string): LinkedInRepostRow => ({
    jobId, companyDomain: "acme.com", title, url: `https://jobs.example/${jobId}`, postedOn: null, firstSeenAt, lastSeenAt,
  });
  const twice = (title: string) => [row("a", title, "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z"), row("b", title, "2026-11-03T00:00:00Z", "2026-12-01T00:00:00Z")];
  assert.equal(findLinkedInReposts(twice("Designer"), now).length, 1);
  assert.equal(findLinkedInReposts(twice("General Application"), now).length, 0);
  assert.equal(nextRoleOf("Create your own role"), null);
});

test("posting_kind filter: the postings list asks for real roles, 'pitch' for the rest", () => {
  const plan = (kind: string) => buildJobSearchSql(parseJobSearch(new URLSearchParams({ posting_kind: kind })), "jobs.id");
  assert.match(plan("role").countSql, /jobs\.posting_kind = \?/);
  assert.deepEqual(plan("role").bindings.slice(-1), ["role"]);
  assert.match(plan("pitch").countSql, /jobs\.posting_kind IN \('open_application', 'role_pool'\)/);
  // With nothing asked, the list holds real jobs only. A question for the rest, or posting_kind=any, still finds them.
  assert.deepEqual(buildJobSearchSql(parseJobSearch(new URLSearchParams()), "jobs.id").bindings, ["verified_open", "role"]);
  assert.doesNotMatch(plan("any").countSql, /posting_kind/);
  assert.doesNotMatch(buildJobSearchSql(parseJobSearch(new URLSearchParams({ q: "freelance designer" })), "jobs.id").countSql, /posting_kind/);
  assert.throws(() => parseJobSearch(new URLSearchParams({ posting_kind: "ghost" })), /posting_kind must be one of/);
});

// The deploy runs 0030 by hand (wrangler d1 execute --file) on the live
// database, before the Worker starts. It must work alone on the old schema.
test("migration 0030 runs alone on the old jobs table and swaps the search index", async (t) => {
  const { readFile } = await import("node:fs/promises");
  const { Miniflare } = await import("miniflare");
  const { JOBS_SEARCH_INDEX } = await import("../lib/job-search");
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "m0030" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  const columns = /ON jobs\(([^)]+)\)/.exec(JOBS_SEARCH_INDEX)![1].split(",").map((name) => name.trim())
    .filter((name) => name !== "id" && name !== "posting_kind");
  await db.batch([
    db.prepare(`CREATE TABLE jobs (id TEXT PRIMARY KEY, ${columns.join(", ")}, description TEXT)`),
    db.prepare(`CREATE INDEX jobs_search_idx ON jobs(${["status", "published_at", "id", ...columns.slice(2)].join(", ")})`),
    db.prepare("INSERT INTO jobs (id, status, title) VALUES ('j1', 'verified_open', 'General Application')"),
  ]);
  const statements = (await readFile("drizzle/0030_posting_kind.sql", "utf8")).split("--> statement-breakpoint")
    .map((sql) => sql.trim()).filter(Boolean);
  for (const sql of statements) await db.prepare(sql).run();
  const indexes = (await db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='jobs'").all<{ name: string }>())
    .results.map((row) => row.name);
  assert.ok(indexes.includes("jobs_search_v2_idx"));
  assert.ok(!indexes.includes("jobs_search_idx"));
  assert.deepEqual(await db.prepare("SELECT posting_kind AS kind, posting_kind_version AS version FROM jobs").first(), { kind: "role", version: 0 });
  // The index in the file is the one the code checks for and plans on.
  const fileIndex = statements.find((sql) => sql.startsWith("CREATE INDEX"))!.replace(/[`\s;]/g, "");
  assert.equal(fileIndex, JOBS_SEARCH_INDEX.replace(/[`\s;]/g, ""));
});

// The jobs API routes refuse parameters that are not in JOB_SEARCH_PARAMETERS,
// and the MCP tool copies only the keys it lists. Both must pass posting_kind.
test("posting_kind reaches the jobs API, the dashboard API and the MCP search tool", async () => {
  const { readFile } = await import("node:fs/promises");
  assert.ok(JOB_SEARCH_PARAMETERS.has("posting_kind"));
  let sent = "";
  const tools = radarTools({ searchJobs: async (params: URLSearchParams) => { sent = params.toString(); return {}; } } as unknown as McpHandlers);
  const search = tools.find((tool) => tool.name === "search_jobs")!;
  await search.run({ posting_kind: "pitch" });
  assert.match(sent, /(^|&)posting_kind=pitch(&|$)/);
  assert.ok(JSON.stringify(search).includes("posting_kind"));
  // No code path creates the old index again; data.ts only drops it.
  for (const file of ["lib/data.ts", "lib/job-search.ts", "db/schema.ts"]) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /CREATE INDEX[^;`]*\bjobs_search_idx\b/, file);
    assert.doesNotMatch(source, /index\("jobs_search_idx"\)/, file);
  }
});
