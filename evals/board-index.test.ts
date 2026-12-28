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

test("Wikidata facts match by website, or by name only when the site name agrees", async () => {
  const { mergeCompanyFacts, plainCompanyName } = await import("../lib/board-index");
  assert.equal(plainCompanyName("Black Duck Software, Inc. "), "Black Duck Software");
  const registrable = (host: string) => host.replace(/^www\./, "");
  const facts = mergeCompanyFacts(
    [{ name: "Instacart", domain: "instacart.careers" }, { name: "Render ", domain: "render.com" }, { name: "Capco", domain: "capco.com" }],
    [
      { w: { value: "https://www.instacart.com/" }, label: { value: "Instacart" }, listed: { value: "Q13677" } },
      { w: { value: "https://www.renderco.com/" }, label: { value: "Render" }, listed: { value: "Q1" } },
      { w: { value: "https://www.capco.com" }, inception: { value: "1998-01-01T00:00:00Z" }, parent: { value: "Q2" } },
    ],
    registrable,
  );
  assert.equal(facts.get("instacart.careers")?.listed, true);
  assert.equal(facts.has("render.com"), false);
  assert.equal(facts.get("capco.com")?.foundedYear, 1998);
  assert.equal(classifyBoard({ name: "Capco", domain: "capco.com", northAmericaJobs: 60, foundedYear: 1998 }), "old");
  assert.equal(classifyBoard({ name: "Acme", domain: "acme.ai", northAmericaJobs: 6, hasParent: true }), "large");
  assert.equal(classifyBoard({ name: "Moss Consulting", domain: "mossconsulting.com", northAmericaJobs: 6 }), "agency");
  assert.equal(classifyBoard({ name: "Canada Infrastructure Bank", domain: "cib-bic.ca", northAmericaJobs: 6 }), "agency");
});

test("a Greenhouse or Lever board on a .com site needs startup evidence", () => {
  const tech = { jobs: 8, startup: 0.7, tech: 0.4 };
  assert.equal(classifyBoard({ provider: "ashby", name: "Leavitt", domain: "leavitt.com", northAmericaJobs: 40 }), "needs_evidence");
  assert.equal(classifyBoard({ provider: "greenhouse", name: "Van Metre", domain: "vanmetre.com", northAmericaJobs: 12 }), "needs_evidence");
  assert.equal(classifyBoard({ provider: "greenhouse", name: "Chainguard", domain: "chainguard.dev", northAmericaJobs: 54, roles: tech }), "startup");
  assert.equal(classifyBoard({ provider: "lever", name: "Tend", domain: "hellotend.com", northAmericaJobs: 23, knownStartup: true }), "startup");
  assert.equal(classifyBoard({ provider: "ashby", name: "Gorgias", domain: "gorgias.com", northAmericaJobs: 8, roles: tech }), "startup");
  assert.equal(classifyBoard({ provider: "ashby", name: "Fresno Summit Advisors", domain: "fresnosummit.com", northAmericaJobs: 9 }), "agency");
});

test("agencies, investors and workforce firms on Ashby are not startups", () => {
  for (const name of ["United Talent Agency", "GreenLight Workforce Solutions Inc", "TriEdge Investments", "Embedding VC", "Ria Money Transfer", "Strategic Growth Partners"]) {
    assert.equal(classifyBoard({ provider: "ashby", name, domain: "example.com", northAmericaJobs: 10 }), "agency", name);
  }
  assert.equal(classifyBoard({ provider: "ashby", name: "Form Energy, Inc", domain: "formenergy.com", northAmericaJobs: 169, text: { jobs: 169, startup: 1, agency: 0 } }), "startup");
});

test("the size rule is a setting; a parent company stays large", async () => {
  const { classifyBoard, sizeLimitsFromEnv } = await import("../lib/board-index");
  const big = { name: "Anduril Industries", domain: "anduril.com", provider: "greenhouse", northAmericaJobs: 2525, employees: 6000 };
  assert.equal(classifyBoard(big), "large");
  const off = sizeLimitsFromEnv({ BOARD_INDEX_LARGE_JOBS: "0", BOARD_INDEX_LARGE_EMPLOYEES: "0" });
  assert.notEqual(classifyBoard(big, off), "large");
  assert.equal(classifyBoard({ ...big, hasParent: true }, off), "large");
  assert.deepEqual(sizeLimitsFromEnv({}), { maxJobs: 250, maxEmployees: 2000 });
  assert.deepEqual(sizeLimitsFromEnv({ BOARD_INDEX_LARGE_JOBS: "x" }).maxJobs, 250);
});
