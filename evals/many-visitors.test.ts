import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { withStoreRules } from "../lib/edge-cache";
import { handleMcpHttp, type McpTool } from "../lib/radar/mcp";
import { BUSY_TEXT, isCounted, mayPass, visitorKey } from "../lib/visitor-limit";
import { realDatabase, watchDatabase } from "../lib/watched-db";

const STORE = "Cloudflare-CDN-Cache-Control";
const rules = (path: string, init: ResponseInit = {}, failed = false, method = "GET") =>
  withStoreRules(method, new URL(path, "https://site.example"), new Response("x", init), failed);
const cached = (value: string) => ({ headers: { "Cache-Control": value } });

test("public pages are stored; answers that must be new or private are not", () => {
  for (const path of ["/", "/.rsc", "/postings", "/postings?q=nurse", "/postings.rsc", "/company/ramp-com", "/job/job_1", "/raises"]) {
    assert.match(rules(path, cached("no-store, must-revalidate")).headers.get(STORE)!, /^max-age=300, stale-while-revalidate=/, path);
  }
  assert.match(rules("/api/v1/jobs?q=a", cached("public, max-age=180, s-maxage=600")).headers.get(STORE)!, /^max-age=600,/);
  // The refresh job reads coverage directly after it writes, and fails when it sees old figures.
  for (const path of ["/api/v1/coverage", "/api/v1/boards", "/api/v1/pipeline/selftest", "/find?q=a&exclude_companies=acme"]) {
    assert.equal(rules(path, cached("public, max-age=180, s-maxage=600")).headers.get(STORE), "no-store", path);
  }
  // Without a header, Cloudflare stores an answer for 2 hours.
  assert.equal(rules("/api/new").headers.get("Cache-Control"), "no-store");
  assert.equal(rules("/api/internal/people", cached("public, s-maxage=600")).headers.get("Cache-Control"), "no-store");
  assert.equal(rules("/company/nobody", { status: 404, ...cached("no-store") }).headers.get(STORE), null);
  assert.equal(rules("/", cached("no-store"), false, "POST").headers.get(STORE), null);
});

test("a page with a missing part is not stored, and the last good copy can be shown", () => {
  const page = rules("/raises", cached("no-store"), true);
  assert.equal(page.status, 503);
  assert.equal(page.headers.get("Cache-Control"), "no-store");
  assert.equal(page.headers.get(STORE), null);
  assert.equal(rules("/raises.rsc", cached("no-store"), true).status, 200);
});

test("the watched database works as the real one and reports failures", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "watched" } });
  t.after(() => miniflare.dispose());
  const failures: unknown[] = [];
  const real = await miniflare.getD1Database("DB") as unknown as D1Database;
  const db = watchDatabase(real, (error) => failures.push(error));
  // The set-up of tables is remembered by this object. A new one each time would set up the tables for each request.
  assert.equal(realDatabase(db), real);
  assert.equal(realDatabase(watchDatabase(db, () => {})), real);
  await db.prepare("CREATE TABLE a (n INTEGER UNIQUE)").run();
  await db.batch([1, 2].map((n) => db.prepare("INSERT INTO a VALUES (?)").bind(n)));
  assert.equal(await db.prepare("SELECT MAX(n) AS n FROM a").first("n"), 2);
  assert.deepEqual(await db.prepare("SELECT n FROM a WHERE n > ?").bind(1).first(), { n: 2 });
  assert.equal((await db.prepare("SELECT n FROM a").all()).results.length, 2);
  await assert.rejects(db.prepare("SELECT n FROM missing").all());
  assert.equal(failures.length, 0, "a missing table is handled by the reader");
  await assert.rejects(db.prepare("INSERT INTO a VALUES (1)").run());
  assert.equal(failures.length, 1);
});

test("limits count an address, let the Worker's own calls pass, and fail open", async () => {
  const seen: string[] = [];
  const limiter = (success: boolean) => ({ limit: async ({ key }: { key: string }) => { seen.push(key); return { success }; } });
  assert.equal(await mayPass({ VISITOR_LIMIT: limiter(false) }, "VISITOR_LIMIT", null), true);
  assert.equal(await mayPass({ VISITOR_LIMIT: limiter(false) }, "VISITOR_LIMIT", "1.2.3.4"), false);
  assert.equal(await mayPass({ AGENT_LIMIT: limiter(true), ALL_LIMIT: limiter(false) }, "AGENT_LIMIT", "1.2.3.4"), false);
  assert.equal(await mayPass({ VISITOR_LIMIT: { limit: async () => { throw new Error("down"); } } }, "VISITOR_LIMIT", "1.2.3.4"), true);
  assert.deepEqual(seen, ["1.2.3.4", "1.2.3.4", "all"]);
  assert.equal(visitorKey("2001:0db8:0:1:aaaa::1"), visitorKey("2001:db8::1:bbbb:0:0:2"));
  assert.notEqual(visitorKey("2001:db8::1"), visitorKey("2001:db9::1"));
  assert.ok(isCounted("/postings") && isCounted("/api/v1/jobs"));
  assert.ok(!isCounted("/api/internal/refresh") && !isCounted("/logo/ramp.com") && !isCounted("/api/mcp"));
});

test("each MCP call in a batch counts, and a busy database gives a plain message", async () => {
  const tools: McpTool[] = [
    { name: "ok", description: "", inputSchema: {}, run: async () => 1 },
    { name: "busy", description: "", inputSchema: {}, run: async () => { throw new Error("D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window."); } },
  ];
  const call = (name: string, id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name } });
  const send = async (body: unknown, left: number) => (await handleMcpHttp(
    new Request("https://site.example/api/mcp", { method: "POST", body: JSON.stringify(body) }), tools, async () => left-- > 0)).json();
  const replies = await send([call("ok", 1), call("ok", 2), { jsonrpc: "2.0", id: 3, method: "tools/list" }], 1) as Array<{ result: { isError?: boolean } }>;
  assert.deepEqual(replies.map(({ result }) => result.isError), [false, true, undefined]);
  const busy = await send(call("busy", 1), 5) as { result: { content: Array<{ text: string }> } };
  assert.equal(busy.result.content[0].text, BUSY_TEXT);
  assert.ok((await send(Array.from({ length: 21 }, (_, id) => call("ok", id)), 99) as { error?: unknown }).error);
});
