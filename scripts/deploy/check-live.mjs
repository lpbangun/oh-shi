#!/usr/bin/env node
/**
 * Checks the live site after a deploy, one request at a time (parallel requests
 * overload D1). Exits 1 on the first failed check, so the deploy job rolls back.
 * Usage: node scripts/deploy/check-live.mjs <base url> <expected sha>
 */
const base = (process.argv[2] || "https://ohshi.lpbangun.workers.dev").replace(/\/+$/, "");
const sha = process.argv[3] || process.env.EXPECTED_SHA || "";

/** The daily stop and the visitor limits do what they must do. They are no fault of the new version. */
export class NotNow extends Error {}

async function get(path, timeout = 60_000) {
  const started = Date.now();
  const response = await fetch(`${base}${path}`, { headers: { "cache-control": "no-cache" }, signal: AbortSignal.timeout(timeout) });
  if (response.status === 429) throw new NotNow("too many requests from this address");
  if (response.status === 503 && /paused/.test(await response.clone().text())) throw new NotNow("searches are paused until 00:00 UTC");
  return { response, ms: Date.now() - started };
}

/** The checks in order: each returns a short result line or throws. */
export const CHECKS = [
  ["deployed code", async () => {
    // The new version can take a few seconds to reach every Cloudflare place.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const body = await (await get("/api/v1/coverage")).response.json();
      if (!sha || body.deployed_sha === sha) return `${body.deployed_sha}, ${body.data.verifiedOpenJobs} open jobs`;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    throw new Error(`coverage still shows another sha, not ${sha}`);
  }],
  ["selftest", async () => {
    const body = await (await get("/api/v1/pipeline/selftest")).response.json();
    if (!body.passed) throw new Error("selftest did not pass");
    return "passed";
  }],
  ...["/", "/postings", "/companies", "/raises", "/connect", "/how-it-works", "/privacy", "/terms", "/removal", "/skill.md", "/llms.txt", "/logo/ramp.com"].map((path) => [`page ${path}`, async () => {
    const { response, ms } = await get(path);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await response.arrayBuffer();
    // The second request shows if Cloudflare stored the page (HIT); that is no reason to roll back.
    const again = await get(path);
    await again.response.arrayBuffer();
    return `200 in ${ms} ms, again in ${again.ms} ms (${again.response.headers.get("cf-cache-status") || "no store"})`;
  }]),
  ["agent check (MCP)", async () => {
    const { execFileSync } = await import("node:child_process");
    execFileSync("node", ["scripts/agent-check.mjs", base], { stdio: "inherit" });
    return "passed";
  }],
  ["one job", async () => {
    const jobs = await (await get("/api/v1/jobs?limit=1")).response.json();
    const job = Array.isArray(jobs.data) ? jobs.data[0] : jobs.data?.jobs?.[0];
    if (!job?.id) throw new Error("no job in /api/v1/jobs");
    const one = await get(`/api/v1/jobs/${encodeURIComponent(job.id)}`);
    if (!one.response.ok) throw new Error(`job ${job.id}: HTTP ${one.response.status}`);
    return job.id;
  }],
  ...["software engineer", "product designer, remote US, over $150K", "first software job in Toronto, new CS graduate"].map((q) => [`search "${q}"`, async () => {
    const { response, ms } = await get(`/api/v1/jobs?q=${encodeURIComponent(q)}&limit=20`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    const jobs = Array.isArray(body.data) ? body.data : body.data?.jobs || [];
    if (!jobs.length) throw new Error("no jobs");
    const find = await get(`/find?q=${encodeURIComponent(q)}`);
    const text = await find.response.text();
    if (!find.response.ok || text.length < 200) throw new Error(`/find: HTTP ${find.response.status}, ${text.length} characters`);
    return `${jobs.length} jobs in ${ms} ms; /find ${text.length} characters`;
  }]),
  ["search check", async () => {
    // The paid check can be off or at its limit; then the list stays as it is, and that is no reason to roll back.
    const q = "software engineer at a healthcare startup";
    const list = await (await get(`/api/v1/dashboard/postings?q=${encodeURIComponent(q)}&limit=10&sort=best`)).response.json();
    const response = await fetch(`${base}/api/v1/dashboard/postings/check`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q, ids: list.data.map((job) => job.id) }), signal: AbortSignal.timeout(60_000),
    });
    if (response.status === 429 || response.status === 503) throw new NotNow(`HTTP ${response.status}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { checked, misfits } = await response.json();
    return checked ? `${misfits.length} of ${list.data.length} jobs hidden` : "not checked: no key, switched off, or a limit is reached";
  }],
];

/**
 * Runs one check, and once more after `waitMs` when it fails. D1 can refuse
 * requests for a few seconds ("D1 DB is overloaded ... within a 10 second window")
 * while a scheduled job writes; on 28 Dec 2026 that rolled back a good deploy.
 * A fault that stays fails both tries.
 */
export async function runCheck(check, waitMs = 20_000, sleep = (ms) => new Promise((done) => setTimeout(done, ms))) {
  try { return { line: await check(), retried: false }; }
  catch (first) {
    console.log(`wait ${first instanceof Error ? first.message : String(first)}; trying again in ${Math.round(waitMs / 1000)} s`);
    await sleep(waitMs);
    try { return { line: await check(), retried: true }; }
    catch (second) {
      if (second instanceof NotNow) return { line: `not checked: ${second.message}`, retried: true };
      throw second;
    }
  }
}

async function main() {
  let failed = 0;
  for (const [name, check] of CHECKS) {
    try { const { line, retried } = await runCheck(check); console.log(`ok   ${name}: ${line}${retried ? " (second try)" : ""}`); }
    catch (error) { failed += 1; console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (failed) { console.error(`${failed} checks failed.`); process.exit(1); }
  console.log("All checks passed.");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
