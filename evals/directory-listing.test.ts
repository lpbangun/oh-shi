import assert from "node:assert/strict";
import test from "node:test";
import { proofResponse } from "../lib/directory-proof";
import { handleMcpMessage, radarTools, type McpHandlers } from "../lib/radar/mcp";
import { changeAnswer, companyAnswer, coverageAnswer, postAnswer, raiseAnswer, trackerAnswer } from "../lib/radar/mcp-answers";

const none = async () => ({});
const tools = radarTools({ searchJobs: none, getJob: none, getCompany: none, listRaises: none, getTrackers: none, listXSignals: none, getCoverage: none } as McpHandlers);

test("tool descriptions follow the rules of the app directories", () => {
  assert.deepEqual(tools.map((tool) => tool.name), ["search_jobs", "get_job", "get_company", "list_raises", "get_trackers", "list_x_signals", "get_coverage"]);
  for (const { name, description } of tools) {
    assert.ok(description.length <= 1_100, `${name}: ${description.length} characters`);
    // A description says what the tool does. It does not tell the model how to behave or steer it to other services.
    assert.doesNotMatch(description, /\b(?:you must|always|never|ignore|instead of|tell the person|ask the person|do not use)\b/i, name);
  }
});

test("a call without a needed value says which one", async () => {
  const reply = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_company", arguments: {} } }, tools) as { result: { isError: boolean; content: Array<{ text: string }> } };
  assert.equal(reply.result.isError, true);
  assert.equal(reply.result.content[0].text, "get_company needs a value for: company.");
});

test("agent answers keep the facts and drop internal fields", () => {
  const raise = raiseAnswer({ id: "acme:seed:1", company_name: "Acme", company_domain: "acme.com", round_type: "seed", round_inferred: true, amount_usd: 5e6, announced_on: "2026-12-01",
    evidence: ["https://a.example", "https://b.example", "https://c.example"], investors: [], industry: null, country: "US", confidence: 90, confirmed_by: "x", check: { checked_at: "x", outcome: "open_jobs" } });
  assert.deepEqual(raise, { company: "Acme", company_domain: "acme.com", round: "seed", round_is_our_estimate: true, amount_usd: 5e6, announced_on: "2026-12-01", country: "US",
    sources: ["https://a.example", "https://b.example"], has_open_jobs: true });
  assert.deepEqual(postAnswer({ kind: "hiring", company_name: "Acme", company_domain: null, posted_at: "2026-12-20T21:44:54.000Z", roles: ["Designer"], id: "1", url: "https://x.com/a/status/1", author_handle: "a" }),
    { kind: "hiring", company: "Acme", posted_on: "2026-12-20", roles: ["Designer"], posted_by: "a", url: "https://x.com/a/status/1" });
  const tracker = trackerAnswer({ company_name: "Acme", company_domain: "acme.com", computed_at: "x", model_version: "m", expected: { status: "no_recent_raise" },
    next_roles: { method: "m", period: { from: "a", to: "b" }, roles: [{ role: "Sales", percent: "about 25%", probability: 0.25, reason: "r" }], early_signal: null }, posting_age: { score: null, receipts: [] } });
  assert.doesNotMatch(JSON.stringify(tracker), /computed_at|model_version|method|probability|expected_hiring|posting_age/);
  assert.match(JSON.stringify(tracker), /about 25%/);
  assert.equal(trackerAnswer(null), null);
  assert.deepEqual(companyAnswer({ id: "company_1", name: "Acme", domain: "acme.com", stage: "Not published", openJobCount: 0 }), { name: "Acme", domain: "acme.com", open_job_count: 0 });
  assert.deepEqual(changeAnswer({ id: "c", occurredAt: "2026-12-29T10:00:00Z", title: "Designer opened", sourceUrl: "https://a.example" } as never), { on: "2026-12-29", what: "Designer opened", url: "https://a.example" });
  assert.deepEqual(coverageAnswer({ verifiedOpenJobs: 3, activeCompanies: 2, jobsAddedLast24Hours: 1, lastCanonicalRefresh: "t" }),
    { open_jobs: 3, companies_with_open_jobs: 2, jobs_added_last_24_hours: 1, last_check_of_job_boards: "t" });
});

test("the proof of a directory is plain text, and not found when it is empty", async () => {
  const proofs = { "/a": { text: "", type: "text/plain" }, "/b": { text: "abc", type: "text/plain" } };
  assert.equal(proofResponse("/a", proofs), null);
  assert.equal(proofResponse("/constructor", proofs), null);
  assert.equal(await proofResponse("/b", proofs)!.text(), "abc");
});
