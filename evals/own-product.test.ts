import assert from "node:assert/strict";
import test from "node:test";
import { classifyBoard } from "../lib/board-index";
import { makesOwnProductAndGrows, productProof } from "../lib/own-product";

const now = new Date("2026-12-28T12:00:00Z");
const jobs = (description: string, publishedAt = "2026-12-10") => Array.from({ length: 4 }, () => ({ description, publishedAt }));
const proves = (name: string, description: string, publishedAt?: string) => makesOwnProductAndGrows(productProof(name, jobs(description, publishedAt), now));

test("own tech product and a growing team is a startup, without a word about investors", () => {
  assert.equal(proves("Acme", "<p>Acme is a search platform for marketing teams.</p><p>We are growing and hire in all teams.</p>"), true);
  assert.equal(proves("Acme", "We design and build our own drones in Ohio. Join our growing team."), true);
});

test("a product without growth, or growth without a product, proves nothing", () => {
  assert.equal(proves("Acme", "Acme is a search platform for marketing teams."), false);
  assert.equal(proves("Acme", "We run dental offices in Ohio. We are growing fast."), false);
  assert.equal(proves("Acme", "Acme is a search platform for marketing teams. We are growing.", "2026-08-01"), false);
  assert.equal(proves("Acme", "You have experience with our platform. We are growing."), false);
});

test("service firms, non-profits and companies on a stock exchange are not proven", () => {
  const more = " Our platform helps teams. We are growing.";
  assert.equal(proves("Acme", "Acme is a consulting firm." + more), false);
  assert.equal(proves("Acme", "Acme is a value-added reseller." + more), false);
  assert.equal(proves("Acme", "Acme (NYSE: ACME) makes software." + more), false);
  assert.equal(proves("Acme", "We are a non-profit." + more), false);
  assert.equal(proves("Acme", "Acme is part of Globex." + more), false);
});

test("the proof opens the import, also for an older company, but not for a clinic or a large one", () => {
  const product = productProof("Acme", jobs("Acme is a search platform. We are growing."), now);
  const facts = { provider: "greenhouse", name: "Acme", domain: "acme.com", northAmericaJobs: 9, roles: { jobs: 9, startup: 0.5, tech: 0.2 }, product };
  assert.equal(classifyBoard(facts), "startup");
  assert.equal(classifyBoard({ ...facts, product: undefined }), "needs_evidence");
  assert.equal(classifyBoard({ ...facts, foundedYear: 2004 }), "startup");
  assert.equal(classifyBoard({ ...facts, roles: { jobs: 9, startup: 0.1, tech: 0 } }), "needs_evidence");
  assert.equal(classifyBoard({ ...facts, hasParent: true }), "large");
  assert.equal(classifyBoard({ ...facts, listedCompany: true }), "public_company");
});
