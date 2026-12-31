import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { cleanAddress, removesPerson, withStoreRules } from "../lib/edge-cache";
import { handleMcpHttp, type McpTool } from "../lib/radar/mcp";
import { bookRows, countRows, forgetRows, isUsedUp, pauseResponse, rowLimit, ROWS_A_DAY } from "../lib/daily-stop";
import { BUSY_TEXT, bookVisitorRows, isCounted, isSearch, mayCall, mayVisit, withRows, withShortBody } from "../lib/request-limits";
import { visitorKey, visitorLimit } from "../lib/visitor-limit";
import { JobSearchError, parseJobSearch } from "../lib/job-search";
import { realDatabase, watchDatabase } from "../lib/watched-db";

const STORE = "Cloudflare-CDN-Cache-Control";
const rules = (path: string, init: ResponseInit = {}, failed = false, method = "GET") =>
  withStoreRules(method, new URL(path, "https://site.example"), new Response("x", init), failed);
const cached = (value: string) => ({ headers: { "Cache-Control": value } });

test("public pages are stored; answers that must be new or private are not", () => {
  for (const path of ["/", "/.rsc", "/postings", "/postings?q=nurse", "/postings.rsc", "/company/ramp-com", "/job/job_1", "/raises"]) {
    assert.match(rules(path, cached("no-store, must-revalidate")).headers.get(STORE)!, /^max-age=600, stale-while-revalidate=/, path);
  }
  assert.match(rules("/api/v1/jobs?q=a", cached("public, max-age=180, s-maxage=600")).headers.get(STORE)!, /^max-age=600,/);
  assert.match(rules("/home-lists/jobs", cached("public, max-age=300")).headers.get(STORE)!, /^max-age=300,/);
  assert.match(rules("/logo/ramp.com", cached("public, max-age=2592000")).headers.get(STORE)!, /^max-age=2592000, stale-while-revalidate=3600,/);
  // The refresh job reads coverage directly after it writes, and fails when it sees old figures.
  for (const path of ["/api/v1/coverage", "/api/v1/pipeline", "/find?q=a&exclude_companies=acme"]) {
    assert.equal(rules(path, cached("public, max-age=180, s-maxage=600")).headers.get(STORE), "no-store", path);
  }
  // Old copies of the main pages are sent for 1 hour more, not those of one job or company. /privacy says at most 80 minutes.
  for (const [path, more] of [["/", 3600], ["/.rsc", 3600], ["/postings?q=nurse", 3600], ["/raises", 3600], ["/job/job_1", 300], ["/company/ramp-com", 300]] as const) {
    assert.match(rules(path, cached("no-store")).headers.get(STORE)!, new RegExp(`stale-while-revalidate=${more},`), path);
  }
  // vinext gives no header with a page that reads nothing.
  assert.match(rules("/connect").headers.get(STORE)!, /^max-age=600,/);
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
  const busy = rules("/find?q=a", { status: 500 }, true);
  assert.deepEqual([busy.status, busy.headers.get("Retry-After")], [503, "10"], "a busy database is not a broken page");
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
  const limiter = (name: string, success = true) => ({ limit: async ({ key }: { key: string }) => { seen.push(`${name} ${key}`); return { success }; } });
  const all = { VISITOR_LIMIT: limiter("visitor"), SEARCH_LIMIT: limiter("search"), ALL_LIMIT: limiter("all"), AGENT_LIMIT: limiter("agent"), BURST_LIMIT: limiter("burst") };
  const at = (path: string) => new URL(path, "https://site.example");
  assert.equal(await mayVisit({ VISITOR_LIMIT: limiter("visitor", false) }, at("/"), null), true);
  assert.equal(await mayVisit({ VISITOR_LIMIT: { limit: async () => { throw new Error("down"); } } }, at("/"), "1.2.3.4"), true);
  assert.equal(await mayVisit(all, at("/api/removal"), "1.2.3.4"), true);
  assert.deepEqual(seen, []);
  assert.equal(await mayVisit({ ...all, SEARCH_LIMIT: limiter("search", false) }, at("/company/ramp-com"), "1.2.3.4"), true);
  assert.deepEqual(seen.splice(0), ["visitor 1.2.3.4"], "a page of one company is no search");
  assert.equal(await mayVisit(all, at("/postings?q=nurse"), "1.2.3.4"), true);
  assert.deepEqual(seen.splice(0), ["visitor 1.2.3.4", "burst 1.2.3.4", "search 1.2.3.4", "all all"]);
  for (const name of ["VISITOR_LIMIT", "SEARCH_LIMIT", "ALL_LIMIT"]) {
    assert.equal(await mayVisit({ ...all, [name]: limiter(name, false) }, at("/api/v1/jobs?q=a"), "1.2.3.4"), false, name);
  }
  seen.length = 0;
  assert.equal(await mayVisit({ ...all, LOGO_LIMIT: limiter("logo", false) }, at("/logo/ramp.com"), "1.2.3.4"), false);
  assert.equal(await mayVisit(all, at("/api/mcp"), "1.2.3.4"), true);
  assert.deepEqual(seen.splice(0), ["logo 1.2.3.4", "visitor mcp 1.2.3.4"]);
  assert.equal(await mayCall(all, "1.2.3.4"), true);
  assert.deepEqual(seen, ["burst mcp 1.2.3.4", "agent 1.2.3.4", "all all"]);
  assert.equal(await mayCall({ AGENT_LIMIT: limiter("agent"), ALL_LIMIT: limiter("all", false) }, "1.2.3.4"), false);
  assert.equal(visitorKey("2001:0db8:0:1:aaaa::1"), visitorKey("2001:db8::1:bbbb:0:0:2"));
  assert.notEqual(visitorKey("2001:db8::1"), visitorKey("2001:db9::1"));
  const once = visitorLimit(1);
  assert.deepEqual([once("2001:db8::1"), once("2001:db8::2"), once("2001:db9::1")], [true, false, true]);
  assert.ok(isCounted("/postings") && isCounted("/api/v1/jobs"));
  assert.ok(!isCounted("/api/internal/refresh") && !isCounted("/logo/ramp.com") && !isCounted("/api/mcp"));
  assert.ok(isSearch(at("/exports/jobs.jsonl")) && isSearch(at("/api/v1/raises")) && !isSearch(at("/")) && !isSearch(at("/postings.rsc")));
});

test("one address has a share of the day, not all of it", async () => {
  const search = new URL("https://site.example/find?q=a");
  const answer = (made = Date.now()) => { const headers = new Headers(); withRows(headers, 15_000_000, made); return headers; };
  const headers = answer();
  bookVisitorRows(headers, "9.9.9.9");
  assert.equal([...headers].length, 0, "nobody outside sees the count");
  bookVisitorRows(answer(Date.now() - 60_000), "9.9.9.9");
  bookVisitorRows(answer(), "9.9.9.9");
  assert.equal(await mayVisit({}, search, "9.9.9.9"), true, "a stored answer reads nothing");
  bookVisitorRows(answer(), "9.9.9.9");
  assert.equal(await mayVisit({}, search, "9.9.9.9"), false);
  assert.equal(await mayVisit({}, search, "9.9.9.8"), true, "another visitor");
  assert.equal(await mayVisit({}, new URL("https://site.example/"), "9.9.9.9"), true, "the main pages stay open");
});

test("a long text is refused before it is read to the end, and a short one arrives unchanged", async () => {
  const send = (body: BodyInit, headers = {}) => new Request("https://site.example/api/mcp", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  assert.equal(await (await withShortBody(send("a=b&c=é", { "x-a": "1" })))!.text(), "a=b&c=é");
  assert.equal(await withShortBody(send("x", { "content-length": "9000000" })), null);
  let read = 0;
  const endless = new ReadableStream({ pull(controller) { read += 1; controller.enqueue(new Uint8Array(50_000)); } });
  assert.equal(await withShortBody(send(endless)), null);
  assert.ok(read < 10, `${read} parts read`);
  const page = new Request("https://site.example/");
  assert.equal(await withShortBody(page), page);
});

test("a refused question is stored for a short time, and deep pages are refused before the search", () => {
  assert.equal(rules("/api/v1/jobs?limit=zz", { status: 400 }).headers.get(STORE), "max-age=300");
  assert.equal(rules("/api/v1/jobs?limit=zz&exclude_companies=a", { status: 400 }).headers.get(STORE), null);
  assert.equal(rules("/api/v1/jobs?limit=zz", { status: 400 }, true).headers.get(STORE), null);
  const ask = (query: string) => () => parseJobSearch(new URLSearchParams(query), { allowOffset: true, allowPage: true });
  for (const query of ["cursor=v2.jobs.999999", "offset=999999", "page=99999", `q=${"a".repeat(501)}`]) assert.throws(ask(query), JobSearchError, query.slice(0, 30));
  assert.equal(ask("cursor=v2.jobs.20000")().offset, 20_000);
});

test("words that change nothing leave the address before the store sees it", () => {
  const clean = (path: string) => cleanAddress(new URL(path, "https://site.example")).href.slice("https://site.example".length);
  for (const [path, wanted] of [
    ["/exports/jobs.jsonl?x=1", "/exports/jobs.jsonl"], ["/?x=1", "/"], ["/?q=nurse", "/?q=nurse"], ["/company/a?x=1&y=2", "/company/a"], ["/api/v1/pipeline/selftest?x=1", "/api/v1/pipeline/selftest"],
    ["/job/1.rsc?_rsc=ab&x=1", "/job/1.rsc?_rsc=ab"], ["/postings?q=a+b&utm_source=news&ref=x", "/postings?q=a+b"], ["/postings?q=a%20b", "/postings?q=a%20b"],
    ["/postings?_rsc=ab&x=1&q=a", "/postings?q=a"], ["/postings.rsc?q=a&x=1&_rsc=ab", "/postings.rsc?q=a&_rsc=ab"], ["/raises?x=1&days=90", "/raises?days=90"],
    ["/raises?x=1&days=90&round_from=series_b&round_to=series_c&named=1", "/raises?days=90&round_from=series_b&round_to=series_c&named=1"],
    ["/api/v1/raises?x=1&days=90&round_from=series_b&round_to=series_c&named=1&stage=early", "/api/v1/raises?days=90&round_from=series_b&round_to=series_c&named=1&stage=early"],
    ["/api/v1/companies?x=1", "/api/v1/companies"], ["/sitemap.xml?x=1", "/sitemap.xml"], ["/exports/daily-changes.json?x=1", "/exports/daily-changes.json"],
    ["/site-shots/a?small=1", "/site-shots/a?small=1"], ["/api/v1/jobs?limit=1&x=1", "/api/v1/jobs?limit=1&x=1"], ["/removal?result=hidden", "/removal?result=hidden"],
  ]) assert.equal(clean(path), wanted, path);
});

test("each MCP call in a batch counts, and a busy database gives a plain message", async () => {
  const tools: McpTool[] = [
    { name: "ok", title: "Tool", description: "", inputSchema: {}, run: async () => 1 },
    { name: "busy", title: "Tool", description: "", inputSchema: {}, run: async () => { throw new Error("D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window."); } },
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

test("a removal empties the stored pages and works on a busy day; a refused form does not empty them", () => {
  const form = (result: string) => new Response(null, { status: 303, headers: { Location: `/removal?result=${result}#answer` } });
  assert.equal(removesPerson("POST", "/api/removal", form("hidden")), true);
  for (const result of ["received", "invalid", "busy", "failed"]) assert.equal(removesPerson("POST", "/api/removal", form(result)), false, result);
  for (const path of ["/api/internal/people", "/api/internal/removals"]) {
    assert.equal(removesPerson("POST", path, new Response("{}")), true, path);
    assert.equal(removesPerson("GET", path, new Response("{}")), false, path);
    assert.equal(removesPerson("POST", path, new Response("{}", { status: 401 })), false, path);
  }
  for (const path of ["/removal?result=hidden", "/api/removal", "/privacy", "/terms"]) assert.equal(rowLimit(new URL(path, "https://site.example")), Infinity, path);
  assert.equal(isCounted("/api/removal") || isCounted("/removal"), false);
  // The answer to one person's form must not be sent to the next visitor.
  const page = withStoreRules("GET", new URL("https://site.example/removal?result=hidden"), new Response("Done", { headers: { "Cache-Control": "no-store" } }), false);
  assert.equal(page.headers.get("Cache-Control"), "no-store");
  assert.equal(page.headers.has("Cloudflare-CDN-Cache-Control"), false);
});

test("the daily stop counts the rows of all Workers, stops searches first, and starts again the next day", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "rows" } });
  t.after(() => miniflare.dispose());
  const real = await miniflare.getD1Database("DB") as unknown as D1Database;
  await real.prepare("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  await real.batch([1, 2, 3].map((n) => real.prepare("INSERT INTO app_meta VALUES (?, 'x')").bind(`k${n}`)));
  let read = 0;
  const db = watchDatabase(real, () => {}, (rows) => { read += rows; });
  assert.deepEqual(await db.prepare("SELECT value FROM app_meta").first(), { value: "x" });
  assert.equal(await db.prepare("SELECT value FROM app_meta WHERE key='none'").first(), null);
  await assert.rejects(db.prepare("SELECT value FROM app_meta").first("other"));
  assert.ok(read >= 6, `${read} rows`);

  const day = Date.parse("2026-12-28T10:00:00Z");
  forgetRows();
  countRows(ROWS_A_DAY.search - 1, day);
  await bookRows(real, day);
  assert.equal(await isUsedUp(real, ROWS_A_DAY.search, day), false);
  // Another Worker reads the last rows; this one sees that after 30 seconds at most.
  await real.prepare("UPDATE app_meta SET value = CAST(CAST(value AS INTEGER) + 10 AS TEXT) WHERE key='public_rows:2026-12-28'").run();
  assert.equal(await isUsedUp(real, ROWS_A_DAY.search, day + 31_000), true);
  assert.equal(await isUsedUp(real, ROWS_A_DAY.page, day + 31_000), false);
  assert.equal(await isUsedUp(real, Infinity, day + 31_000), false);
  assert.equal(await isUsedUp(real, ROWS_A_DAY.search, day + 86_400_000), false);
  forgetRows();

  const limit = (path: string) => rowLimit(new URL(path, "https://site.example"));
  for (const path of ["/", "/postings", "/companies", "/api/internal/refresh", "/skill.md", "/api/mcp", "/home-lists/jobs"]) assert.equal(limit(path), Infinity, path);
  for (const path of ["/postings?q=nurse", "/?x=1", "/find?q=a", "/api/v1/jobs", "/exports/jobs.jsonl", "/sitemap.xml", "/company/a?x=1"]) assert.equal(limit(path), ROWS_A_DAY.search, path);
  for (const path of ["/assets/index-ab.js", "/api/mcp"]) assert.equal(limit(path), Infinity, path);
  for (const path of ["/company/ramp-com", "/job/1", "/?utm_source=news&ref=a", "/postings.rsc?_rsc=ab"]) assert.equal(limit(path), ROWS_A_DAY.page, path);
  assert.equal(limit("/api/v1/raises?days=100&offset=0"), ROWS_A_DAY.jobs);

  const answer = pauseResponse(new URL("https://site.example/postings?q=a"), day);
  assert.equal(answer.status, 503);
  assert.equal(answer.headers.get("Retry-After"), String(14 * 3600));
  assert.match(await answer.text(), /paused/);
  assert.equal((await pauseResponse(new URL("https://site.example/api/v1/jobs")).json() as { error: string }).error, "paused");
});
