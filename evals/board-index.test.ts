import assert from "node:assert/strict";
import test from "node:test";
import { boardIndexEvidence, classifyBoard } from "../lib/board-index";

test("board index keeps startups and sorts out the rest", () => {
  const base = { name: "Acme Robotics", domain: "acme.ai", northAmericaJobs: 12 };
  assert.equal(classifyBoard(base), "startup");
  assert.equal(classifyBoard({ ...base, northAmericaJobs: 0 }), "no_us_jobs");
  assert.equal(classifyBoard({ ...base, domain: null }), "no_website");
  assert.equal(classifyBoard({ ...base, listedCompany: true }), "public_company");
  assert.equal(classifyBoard({ ...base, name: "County of Marin", domain: "marincounty.gov" }), "gov_edu_health_nonprofit");
  assert.equal(classifyBoard({ ...base, name: "Code for America", domain: "codeforamerica.org" }), "gov_edu_health_nonprofit");
  assert.equal(classifyBoard({ ...base, name: "Apex Staffing" }), "agency");
  assert.equal(classifyBoard({ ...base, northAmericaJobs: 900 }), "large");
  assert.equal(classifyBoard({ ...base, northAmericaJobs: 900, knownStartup: true }), "startup");
  assert.equal(classifyBoard({ ...base, foundedYear: 1999 }), "old");
  const evidence = boardIndexEvidence({ name: "Acme", domain: "acme.ai", provider: "ashby", boardId: "acme", careersUrl: "https://jobs.ashbyhq.com/acme", observedAt: "2026-12-23T00:00:00Z" });
  assert.equal(evidence.sourceId, "board-index:ashby:acme");
  assert.equal(evidence.sourceId.split(":").pop(), "acme");
});

test("law firms, roofers and agencies are not startups", () => {
  for (const name of ["Foley Hoag LLP", "3MG Roofing & Solar", "Acceleration Partners"]) {
    assert.equal(classifyBoard({ name, domain: "example.com", northAmericaJobs: 4 }), "agency", name);
  }
});
