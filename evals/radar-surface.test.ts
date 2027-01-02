import assert from "node:assert/strict";
import test from "node:test";
import { handleMcpHttp, radarTools, type McpHandlers } from "../lib/radar/mcp";
import { validateRaise } from "../lib/radar/import";
import { computeTrackers, latestRaises } from "../lib/radar/compute-trackers";
import { LAST_STOP, ROUND_STOPS } from "../lib/raise-rounds";

const calls: Array<[string, unknown]> = [];
const handlers: McpHandlers = {
  async searchJobs(params) { calls.push(["searchJobs", params.toString()]); return { total: 0, jobs: [] }; },
  async getCompany(key) { calls.push(["getCompany", key]); return { found: false }; },
  async listRaises(days, limit, quiet, filter) { calls.push(["listRaises", [days, limit, quiet, filter]]); return []; },
  async getTrackers(input) { calls.push(["getTrackers", input]); return []; },
  async listXSignals(input) { calls.push(["listXSignals", input]); return []; },
};

type RpcReply = { result: { serverInfo: { name: string }; tools: Array<{ name: string }>; isError: boolean }; error: { code: number } };
const rpc = async (response: Response | Promise<Response>) => (await (await response).json()) as RpcReply;
const rpcBatch = async (response: Response | Promise<Response>) => (await (await response).json()) as RpcReply[];

const post = (body: unknown) => new Request("https://ohshi.work/api/mcp", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

test("MCP server initializes, lists tools and clamps tool arguments", async () => {
  const tools = radarTools(handlers);
  const init = await rpc(handleMcpHttp(post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }), tools));
  assert.equal(init.result.serverInfo.name, "ohshi");
  const note = await handleMcpHttp(post({ jsonrpc: "2.0", method: "notifications/initialized" }), tools);
  assert.equal(note.status, 202);
  const list = await rpc(handleMcpHttp(post({ jsonrpc: "2.0", id: 2, method: "tools/list" }), tools));
  assert.deepEqual(list.result.tools.map((tool) => tool.name),
    ["search_jobs", "get_company", "list_raises", "get_trackers", "list_x_signals"]);
  const raises = tools.find((tool) => tool.name === "list_raises")!;
  const properties = raises.inputSchema.properties as Record<string, { type?: string; enum?: string[]; description?: string }>;
  for (const key of ["round_from", "round_to"]) {
    assert.equal(properties[key].type, "string");
    assert.deepEqual(properties[key].enum, ROUND_STOPS.map((stop) => stop.key));
  }
  assert.equal(properties.named.type, "boolean");
  assert.equal(properties.named.description, "Only rounds that a source named; no estimate from the amount of an SEC filing");
  const call = await rpc(handleMcpHttp(post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_raises", arguments: { days: 9999, limit: -4 } } }), tools));
  assert.equal(call.result.isError, false);
  assert.deepEqual(calls.at(-1), ["listRaises", [365, 25, false, { rounds: null, named: false }]]);
  await handleMcpHttp(post({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "list_raises", arguments: { round_from: "series_b", round_to: "series_d_plus", named: true } } }), tools);
  assert.deepEqual(calls.at(-1), ["listRaises", [30, 25, false, { rounds: { from: 3, to: LAST_STOP }, named: true }]]);
  await handleMcpHttp(post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_jobs", arguments: { q: "founding engineer", evil: "x" } } }), tools);
  assert.deepEqual(calls.at(-1), ["searchJobs", "q=founding+engineer&limit=30"]);
  const unknown = await rpc(handleMcpHttp(post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "drop_tables" } }), tools));
  assert.equal(unknown.error.code, -32602);
  const bad = await handleMcpHttp(new Request("https://ohshi.work/api/mcp", { method: "POST", body: "{" }), tools);
  assert.equal(bad.status, 400);
  const batch = await rpcBatch(handleMcpHttp(post([{ jsonrpc: "2.0", id: 6, method: "ping" }, { jsonrpc: "2.0", id: 7, method: "ping" }]), tools));
  assert.equal(batch.length, 2);
});

test("raise import validation rejects unsafe or malformed records", () => {
  const good = { companyName: "Acme", companyDomain: "acme.com", roundType: "seed", roundInferred: false, amountUsd: 5e6,
    announcedOn: "2026-12-01", sourceKind: "news", sourceUrl: "https://techcrunch.com/feed", evidenceUrl: "https://techcrunch.com/a", confidence: 60 };
  assert.equal(typeof validateRaise(good), "object");
  assert.equal(validateRaise({ ...good, evidenceUrl: "javascript:alert(1)" }), "sourceUrl/evidenceUrl");
  assert.equal(validateRaise({ ...good, companyDomain: "not a domain" }), "companyDomain");
  assert.equal(validateRaise({ ...good, roundType: "series_z" }), "roundType");
  assert.equal(validateRaise({ ...good, confidence: 101 }), "confidence");
});

test("tracker computation learns timing only from boards tracked before the raise", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const companies = [
    { id: "1", name: "Tracked", domain: "tracked.com", industry: "Fintech", sector: "", stage: "Seed", latestFundingLabel: "Seed", latestFundingDate: "2026-09-01", openJobCount: 2 },
    { id: "2", name: "Late", domain: "late.com", industry: "Fintech", sector: "", stage: "Seed", latestFundingLabel: "Seed", latestFundingDate: "2026-09-01", openJobCount: 1 },
    { id: "3", name: "Fresh", domain: "fresh.com", industry: "Fintech", sector: "", stage: "", latestFundingLabel: "", latestFundingDate: null, openJobCount: 0 },
  ];
  const jobs = [
    { id: "a", companyDomain: "tracked.com", title: "Backend Engineer", status: "closed", firstSeenAt: "2026-06-01T00:00:00Z", publishedAt: null, closedAt: "2026-07-01T00:00:00Z", url: "https://j/a" },
    { id: "b", companyDomain: "tracked.com", title: "Founding Engineer", status: "verified_open", firstSeenAt: "2026-09-11T00:00:00Z", publishedAt: null, closedAt: null, url: "https://j/b" },
    { id: "c", companyDomain: "late.com", title: "Designer", status: "open", firstSeenAt: "2026-11-01T00:00:00Z", publishedAt: null, closedAt: null, url: "https://j/c" },
  ];
  const raises = [{ companyDomain: "fresh.com", roundType: "series_a" as const, announcedOn: "2026-12-01", industry: "Fintech" }];
  assert.equal(latestRaises(companies, raises).get("tracked.com")?.roundType, "seed");
  const post = { companyDomain: "post.example", roundType: "seed" as const, announcedOn: "2026-12-20", industry: null, evidenceJson: '["https://www.instagram.com/p/abc/"]' };
  assert.equal(latestRaises([], [post]).size, 0, "a raise that only a post states feeds no forecast");
  assert.equal(latestRaises([], [{ ...post, confirmStatus: "confirmed" }]).size, 1);
  const snapshots = computeTrackers({ companies, jobs, raises, headcount: [], now });
  const fresh = snapshots.find((item) => item.companyDomain === "fresh.com")!;
  assert.equal(fresh.expected.status, "expected");
  assert.equal(snapshots.find((item) => item.companyDomain === "tracked.com")!.expected.status, "hiring");
  assert.equal(fresh.ghost.label, "insufficient data");
});
