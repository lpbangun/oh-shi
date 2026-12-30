import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedJob } from "../lib/ats-adapters";
import { classifyBoard, isListedName, listedNameSet, mergeCompanyFacts, roleMix } from "../lib/board-index";
import { boardUrl } from "../lib/board-list";
import { saysAgency, saysSelfFunded, saysStartup, textProof } from "../lib/startup-proof";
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

test("a company passes with proof in its own job texts, or as a technology startup on Ashby", () => {
  const facts = { provider: "greenhouse", name: "Acme", domain: "acme.com", northAmericaJobs: 4 };
  const tech = roleMix(["Software Engineer", "Account Executive", "Data Scientist", "Office Manager"]);
  assert.equal(classifyBoard({ ...facts, roles: tech }), "needs_evidence", "the mix of jobs alone is too little on Greenhouse");
  assert.equal(classifyBoard({ ...facts, provider: "ashby", roles: tech }), "startup");
  assert.equal(classifyBoard({ ...facts, text: textProof(["Acme has raised $20M from Accel. You will sell.", "We are a fast-growing startup in Austin."]) }), "startup");
  assert.equal(classifyBoard({ ...facts, provider: "ashby", roles: tech, text: textProof(["You will work on client sites.", "We are a leading consulting firm."]) }), "agency");
});

test("an accounting group with investors is still a services company", () => {
  const group = { provider: "greenhouse", name: "Ascend", domain: "ascend.com", northAmericaJobs: 96 };
  assert.equal(classifyBoard({ ...group, text: { jobs: 96, startup: 0.9, agency: 0.6 } }), "agency");
  assert.equal(classifyBoard({ ...group, text: { jobs: 28, startup: 1, agency: 0.3 } }), "startup");
});

test("only what a company says about itself is proof", () => {
  for (const line of ["We raised a $40M Series A.", "Founded by two engineers, Socket has raised $ https://socket.dev/blog/series-b125M in funding from angels.", "The company is backed by Quinbrook, a leading investor.", "We are a venture-backed company.", "As an early-stage startup, we move fast."]) assert.equal(saysStartup(line), true, line);
  for (const line of ["Experience at a Series A startup is a plus.", "Our clients span venture-backed start-ups.", "We’re not a start-up.", "Pricing is backed by clear analysis.", "Reduce application startup time."]) assert.equal(saysStartup(line), false, line);
  for (const line of ["On behalf of our client, we look for a nurse.", "We are a full-service marketing agency.", "We offer fractional CFO services."]) assert.equal(saysAgency(line), true, line);
  for (const line of ["We do not accept resumes from a recruiting agency.", "Experience at a consulting firm is a plus.", "You will help our clients succeed."]) assert.equal(saysAgency(line), false, line);
});

test("stock-listed companies are out, also those from Y Combinator; one short word proves nothing", () => {
  assert.equal(classifyBoard({ provider: "greenhouse", name: "Airbnb", domain: "airbnb.com", northAmericaJobs: 107, listedCompany: true, knownStartup: true }), "public_company");
  const sec = listedNameSet(["Hims & Hers Health, Inc.", "PagerDuty, Inc.", "EquipmentShare.com Inc", "Definitive Healthcare Corp.", "Circle Internet Group, Inc.", "Arena Group Holdings, Inc.", "Marqeta, Inc.", "monday.com Ltd."]);
  for (const name of ["Hims & Hers", "PagerDuty", "EquipmentShare", "Definitive Healthcare, US"]) assert.equal(isListedName(name, sec), true, name);
  assert.equal(isListedName("Marqeta", sec, "marqeta.com"), true);
  assert.equal(isListedName("monday.com", sec, "monday.com"), true);
  assert.equal(isListedName("Monday", sec, "monday.health"), false);
  for (const name of ["Circle", "Arena", "Crux AI", "Hers"]) assert.equal(isListedName(name, sec), false, name);
});

test("a name match in Wikidata does not give a founding year", () => {
  const rows = [{ w: { value: "https://socket.com/" }, label: { value: "Socket" }, inception: { value: "1994-01-01" } }];
  assert.equal(mergeCompanyFacts([{ name: "Socket", domain: "socket.dev" }], rows, (host) => host).get("socket.dev")?.foundedYear ?? null, null);
});

test("a self-funded company passes without investors, a family firm does not", () => {
  for (const line of ["We've run a profitable business from day one without raising venture funding.", "We’ve been bootstrapped and profitable for fifteen years, with no investors and no board.", "We are a small, self-funded team focused on design.", "We've remained self-funded while reaching 100 million downloads."]) assert.equal(saysSelfFunded(line), true, line);
  for (const line of ["Sell to self-funded employers.", "Experience with self-funded insurance plans.", "Loved by bootstrapped founders.", "We use Bootstrap and React."]) assert.equal(saysSelfFunded(line), false, line);
  const facts = { provider: "greenhouse", name: "Ahrefs", domain: "ahrefs.com", northAmericaJobs: 9, text: { jobs: 9, startup: 0, agency: 0, selfFunded: 0.7 } };
  assert.equal(classifyBoard({ ...facts, roles: { jobs: 9, startup: 0.4, tech: 0 } }), "startup");
  assert.equal(classifyBoard({ ...facts, roles: { jobs: 9, startup: 0.1, tech: 0 } }), "needs_evidence");
});
