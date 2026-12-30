import assert from "node:assert/strict";
import test from "node:test";
import { boardCompanyName } from "../lib/board-index";
import { decentByFacts, decentByModel, decentWithProof, jobFacts, siteFacts } from "../lib/decent-company";

const role = (words: string) => `${words} `.repeat(Math.ceil(1_000 / words.length));

test("free rules: a missing raise is never a reason to refuse a company", () => {
  const own = jobFacts([role("You build our scheduling app"), role("You sell our scheduling app")]);
  assert.equal(decentByFacts(own), "unclear");
  assert.equal(decentByFacts(own, true), "yes");
  // A recruiter writes about the raise of the company that it works for.
  assert.equal(decentByFacts(jobFacts([`${role("You build the app")} We raised a $10M Series A.`])), "unclear");
  assert.equal(decentByFacts(jobFacts(["Apply now", "Join us"])), "no");
  assert.equal(decentByFacts(jobFacts([])), "no");
});

test("model answers: every point must be clear, and no answer means wait", () => {
  const good = { kind: { choice: "own_product", probability: 0.9 }, used: { yes: 0.8 }, concrete: { yes: 0.9 }, jobs_real: { yes: 0.9 } };
  assert.equal(decentByModel(good), "yes");
  assert.equal(decentByModel({ ...good, used: { yes: 0.2 } }), "unclear");
  assert.equal(decentByModel({ ...good, used: { yes: 0.2 } }, true), "yes");
  assert.equal(decentByModel({ ...good, concrete: { yes: 0.1 } }), "unclear");
  assert.equal(decentByModel({ ...good, kind: { choice: "own_product", probability: 0.4 }, concrete: { yes: 0.1 } }), "no");
  assert.equal(decentByModel({ ...good, kind: { choice: "services", probability: 0.8 } }), "no");
  assert.equal(decentByModel({ ...good, kind: { choice: "services", probability: 0.4 } }), "unclear");
  assert.equal(decentByModel(null), "unclear");
  assert.equal(decentByModel({}), "unclear");
});

test("home page text has no code in it", () => {
  assert.equal(siteFacts("<script>var a=1</script><p>Payroll&nbsp;for clinics</p>").text, "Payroll for clinics");
});

test("free startup proof and a clear product are enough; without the proof the company waits", () => {
  const weak = { kind: { choice: "own_product", probability: 0.97 } };
  assert.equal(decentWithProof("unclear", weak, true), "yes");
  assert.equal(decentWithProof("unclear", weak, false), "unclear");
  assert.equal(decentWithProof("no", weak, true), "no");
  assert.equal(decentWithProof("unclear", null, true), "unclear");
});

test("a board title is not always the company name", () => {
  assert.deepEqual(["Kaseya Careers", "LILT (Production)", "Coupang Internal", "Careers", "Socket"].map(boardCompanyName), ["Kaseya", "LILT", "Coupang", "Careers", "Socket"]);
});
