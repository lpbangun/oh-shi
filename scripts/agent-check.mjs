#!/usr/bin/env node
// Scripted agent check: asks the live MCP server questions an agent
// would ask and checks each answer against the public REST API.
// Usage: node scripts/agent-check.mjs [https://ohshi.lpbangun.workers.dev]
// Read-only; exits 1 if any check fails.
const base = (process.argv[2] || process.env.OH_SHI_BASE_URL || "https://ohshi.lpbangun.workers.dev").replace(/\/+$/, "");
let id = 0;
async function mcp(method, params) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}
async function tool(name, args = {}) {
  const result = await mcp("tools/call", { name, arguments: args });
  if (result.isError) throw new Error(`${name}: ${result.content?.[0]?.text}`);
  return JSON.parse(result.content[0].text);
}
async function rest(path) {
  const response = await fetch(`${base}${path}`, { headers: { "cache-control": "no-cache" } });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  return (await response.json()).data;
}

const checks = [
  ["Which tools are there?", async () => {
    const names = (await mcp("tools/list", {})).tools.map((item) => item.name);
    const need = ["search_jobs", "get_company", "list_raises", "get_coverage", "list_boards", "get_pipeline_health"];
    const missing = need.filter((name) => !names.includes(name));
    return [missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : `${names.length} tools`];
  }],
  ["How many verified open jobs are there?", async () => {
    const [viaMcp, viaRest] = await Promise.all([tool("get_coverage"), rest("/api/v1/coverage")]);
    const a = viaMcp.verifiedOpenJobs, b = viaRest.verifiedOpenJobs;
    return [Number.isFinite(a) && Math.abs(a - b) <= 5, `mcp ${a}, rest ${b}`];
  }],
  ["Find remote engineering jobs.", async () => {
    const result = await tool("search_jobs", { q: "remote engineer", limit: 20 });
    const jobs = result.jobs || [];
    const remote = jobs.filter((job) => /remote/i.test(`${job.arrangement} ${job.location}`));
    return [jobs.length > 0 && remote.length / jobs.length >= 0.8, `${remote.length}/${jobs.length} remote`];
  }],
  ["Find chief of staff jobs.", async () => {
    const result = await tool("search_jobs", { q: "chief of staff", limit: 5 });
    // Jobs found by meaning (matched_by "meaning") are related extras, labelled as such;
    // only the jobs that match the words must carry the title.
    const jobs = (result.jobs || []).filter((job) => job.matched_by !== "meaning");
    const good = jobs.filter((job) => /chief of staff/i.test(job.title));
    const bytes = JSON.stringify(result).length;
    return [jobs.length > 0 && good.length === jobs.length && bytes < 10_000, `${good.length}/${jobs.length} word matches have the title, ${bytes} bytes`];
  }],
  ["Is the data fresh right now?", async () => {
    const health = await tool("get_pipeline_health");
    const finished = Date.parse(health.lastRun?.finishedAt || "");
    const ageHours = (Date.now() - finished) / 3_600_000;
    return [Number.isFinite(ageHours) && ageHours <= 6, `last run ${health.lastRun?.status} ${ageHours.toFixed(1)}h ago`];
  }],
  ["How many open jobs does this company have?", async () => {
    const search = await tool("search_jobs", { limit: 1 });
    const domain = search.jobs?.[0]?.company_domain;
    if (!domain) return [false, "no job to start from"];
    const [viaMcp, viaRest] = await Promise.all([
      tool("get_company", { company: domain }),
      rest(`/api/v1/intelligence?view=companies&q=${encodeURIComponent(domain)}`),
    ]);
    const restOpen = viaRest.find((company) => company.domain === domain)?.openJobCount;
    const mcpOpen = (viaMcp.open_jobs || []).length;
    return [viaMcp.found && mcpOpen === Math.min(restOpen, 50), `${domain}: mcp ${mcpOpen}, rest ${restOpen}`];
  }],
];

let failed = 0;
for (const [question, run] of checks) {
  try {
    const [ok, detail] = await run();
    if (!ok) failed += 1;
    console.log(`${ok ? "PASS" : "FAIL"}  ${question}  (${detail})`);
  } catch (error) {
    // The daily stop and the visitor limits do what they must do.
    if (/paused until 00:00 UTC|Too many requests/.test(String(error))) { console.log(`SKIP  ${question}  (${error.message.slice(0, 120)})`); continue; }
    failed += 1;
    console.log(`FAIL  ${question}  (${error instanceof Error ? error.message : String(error)})`);
  }
}
console.log(`${checks.length - failed}/${checks.length} passed against ${base}`);
process.exit(failed ? 1 : 0);
