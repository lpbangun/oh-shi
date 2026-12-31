import assert from "node:assert/strict";
import test from "node:test";
import { repostKey } from "../lib/radar/reposts";

test("repostKey keeps seniority and team, drops place tails", () => {
  assert.equal(repostKey("Senior Software Engineer (Remote, US)"), "senior software engineer");
  assert.equal(repostKey("Account Executive - New York, NY"), "account executive");
  assert.equal(repostKey("Account Executive (NYC)"), repostKey("Account Executive (Toronto)"));
  assert.notEqual(repostKey("Senior Engineer"), repostKey("Staff Engineer"));
  assert.notEqual(repostKey("Engineer (Backend)"), repostKey("Engineer (Frontend)"));
  assert.notEqual(repostKey("Engineer - Platform"), repostKey("Engineer - Data"));
  assert.equal(repostKey("ML Engineer (AI)"), "ml engineer ai");
});
