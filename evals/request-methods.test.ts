import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleMcpHttp, type McpTool } from "../lib/radar/mcp";
import { refuseMethod } from "../lib/request-methods";
import { withSafeHeaders } from "../lib/safe-headers";

const status = (path: string, method: string, headers: Record<string, string> = {}) =>
  refuseMethod(new Request(`https://site.example${path}`, { method, headers }))?.status ?? null;

test("pages only read, and nothing takes server actions or uploads", () => {
  for (const path of ["/", "/connect", "/postings?q=a", "/nothing", "/%61pi/mcp", "/connect.rsc"]) {
    assert.equal(status(path, "GET"), null, path);
    assert.equal(status(path, "HEAD"), null, path);
    for (const method of ["POST", "PUT", "DELETE"]) assert.equal(status(path, method), 405, `${method} ${path}`);
  }
  for (const type of ["multipart/form-data; boundary=x", "Multipart/Form-Data; boundary=x", "text/plain, multipart/form-data"]) {
    assert.equal(status("/api/removal", "POST", { "content-type": type }), 415, type);
  }
  for (const name of ["next-action", "x-rsc-action", "Next-Action"]) {
    assert.equal(status("/api/mcp", "POST", { [name]: "" }), 400, name);
    assert.equal(status("/", "GET", { [name]: "a" }), 400, name);
  }
});

test("the requests that the site uses still pass", () => {
  assert.equal(status("/api/mcp", "POST", { "content-type": "application/json" }), null);
  assert.equal(status("/api/removal", "POST", { "content-type": "application/x-www-form-urlencoded" }), null);
  assert.equal(status("/api/internal/refresh", "POST"), null);
  assert.equal(status("/api/v1/jobs", "OPTIONS"), null);
  assert.equal(status("/postings.rsc", "GET", { rsc: "1", accept: "text/x-component" }), null);
});

test("the Worker asks this before anything else", () => {
  const worker = readFileSync("worker/index.ts", "utf8");
  assert.ok(worker.indexOf("refuseMethod(request)") < worker.indexOf("new URL(request.url)"));
  assert.ok(worker.indexOf("refuseMethod(request)") < worker.indexOf("handler.fetch(request"));
});

test("each answer tells the browser how to treat it, and a route can be stricter", () => {
  const page = withSafeHeaders(new Response("x", { status: 404, headers: { "Cache-Control": "no-store" } }));
  assert.equal(page.status, 404);
  assert.equal(page.headers.get("Cache-Control"), "no-store");
  assert.equal(page.headers.get("X-Content-Type-Options"), "nosniff");
  assert.match(page.headers.get("Content-Security-Policy")!, /frame-ancestors 'self'/);
  assert.equal(withSafeHeaders(new Response("x", { headers: { "Content-Security-Policy": "sandbox" } })).headers.get("Content-Security-Policy"), "sandbox");
});

test("MCP hides unknown errors and refuses a very large request", async () => {
  const fails = (error: Error): McpTool[] => [{ name: "a", title: "Tool", description: "", inputSchema: {}, run: async () => { throw error; } }];
  const call = async (body: string, error = new Error("no such column: secret_name")) =>
    (await handleMcpHttp(new Request("https://site.example/api/mcp", { method: "POST", body }), fails(error)));
  const ask = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "a" } });
  assert.doesNotMatch(await (await call(ask)).text(), /secret_name/);
  assert.match(await (await call(ask, Object.assign(new Error("country must be one of: us, ca"), { name: "JobSearchError" }))).text(), /country must be/);
  assert.equal((await call(JSON.stringify({ pad: "x".repeat(250_000) }))).status, 413);
});
