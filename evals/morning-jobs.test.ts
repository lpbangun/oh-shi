import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedJob } from "../lib/ats-adapters";
import { classifyBoard, isListedName, listedNameSet, mergeCompanyFacts, roleMix } from "../lib/board-index";
import { boardUrl } from "../lib/board-list";
import { isEarlyCareer, jobPrint, morningBoards, newJobs, readSeenJobs, startupRole, writeSeenJobs, type NewJobRow } from "../lib/morning-jobs";

const now = new Date("2026-12-28T08:00:00Z");
const job = (externalId: string, publishedAt: string | null) => ({ externalId, title: "Software Engineer", publishedAt }) as NormalizedJob;

test("a title names a startup role, or none", () => {
  const roles: Record<string, string | null> = {
    "Junior Software Engineer": "engineering", "Full-Stack Engineer": "engineering", "Founding Engineer": "engineering",
    "SDR": "sales", "Business Development Representative (BDR)": "sales", "Account Development Representative": "sales", "Founding Account Executive": "sales",
    "Member of Technical Staff": "data_ai", "Senior Data Scientist": "data_ai", "Product Manager, Growth": "product",
    "Chief of Staff": "operations", "Founder’s Associate": "operations", "Growth Marketing Manager": "marketing", "Technical Recruiter": "talent",
    "Registered Nurse, Customer Experience": null, "Retail Sales Associate": null, "Community Manager": null, "Civil Engineer": null, "Warehouse Associate": null,
  };
  for (const [title, role] of Object.entries(roles)) assert.equal(startupRole(title), role, title);
  assert.equal(isEarlyCareer("Junior Software Engineer"), true);
  assert.equal(isEarlyCareer("Senior Software Engineer"), false);
});

test("only a job that the board did not have before is new", () => {
  const before = new Set([jobPrint("1")]);
  const ids = (jobs: NormalizedJob[]) => jobs.map((item) => item.externalId);
  const jobs = [job("1", "2026-12-28T01:00:00Z"), job("2", "2026-12-27T20:00:00Z"), job("3", "2026-06-01T00:00:00Z"), job("4", null)];
  assert.deepEqual(ids(newJobs(jobs, before, now)), ["2", "4"], "job 3 is old and was opened again");
  assert.deepEqual(ids(newJobs(jobs, undefined, now)), ["1", "2"], "without an earlier check the date decides");
  const seen = readSeenJobs(writeSeenJobs(new Map([["ashby:edison scientific", new Set(["1", "2"].map(jobPrint))]])));
  assert.deepEqual(ids(newJobs(jobs, seen.get("ashby:edison scientific"), now)), ["4"]);
  assert.equal(new Set(Array.from({ length: 5_000 }, (_, index) => jobPrint(String(8_202_736_003 + index)))).size, 5_000);
});

test("the import gets boards that the site does not follow, the startup systems first", () => {
  const row = (provider: string, board: string, onSite = false) => ({ provider, board, onSite }) as NewJobRow;
  assert.deepEqual(morningBoards([row("greenhouse", "a"), row("greenhouse", "a"), row("ashby", "b"), row("lever", "c"), row("ashby", "d", true)]), ["ashby:b", "greenhouse:a", "lever:c"]);
  assert.equal(boardUrl("rippling", "acme"), "https://ats.rippling.com/acme/jobs");
});

test("a .com company on Greenhouse passes when its jobs are those of a technology company", () => {
  const facts = { provider: "greenhouse", name: "Acme", domain: "acme.com", northAmericaJobs: 4 };
  assert.equal(classifyBoard(facts), "needs_evidence");
  assert.equal(classifyBoard({ ...facts, roles: roleMix(["Software Engineer", "Account Executive", "Data Scientist", "Office Manager"]) }), "startup");
  assert.equal(classifyBoard({ ...facts, roles: roleMix(["Registered Nurse", "Receptionist", "Software Engineer", "Cook"]) }), "needs_evidence");
  assert.equal(classifyBoard({ ...facts, listedCompany: true, roles: roleMix(["Software Engineer", "Software Engineer", "SDR"]) }), "public_company");
});

test("stock-listed companies are out, also those from Y Combinator; one short word proves nothing", () => {
  assert.equal(classifyBoard({ provider: "greenhouse", name: "Airbnb", domain: "airbnb.com", northAmericaJobs: 107, listedCompany: true, knownStartup: true }), "public_company");
  const sec = listedNameSet(["Hims & Hers Health, Inc.", "PagerDuty, Inc.", "EquipmentShare.com Inc", "Definitive Healthcare Corp.", "Circle Internet Group, Inc.", "Arena Group Holdings, Inc."]);
  for (const name of ["Hims & Hers", "PagerDuty", "EquipmentShare", "Definitive Healthcare, US"]) assert.equal(isListedName(name, sec), true, name);
  for (const name of ["Circle", "Arena", "Crux AI", "Hers"]) assert.equal(isListedName(name, sec), false, name);
});

test("a name match in Wikidata does not give a founding year", () => {
  const rows = [{ w: { value: "https://socket.com/" }, label: { value: "Socket" }, inception: { value: "1994-01-01" } }];
  assert.equal(mergeCompanyFacts([{ name: "Socket", domain: "socket.dev" }], rows, (host) => host).get("socket.dev")?.foundedYear ?? null, null);
});
