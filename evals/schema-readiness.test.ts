import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

// A live database skips initializeDatabase when the readiness probe passes.
// So every jobs column and every table that the ready-database bootstrap adds
// must be named in the probe, or a deploy fails with "no such column".
test("readiness probe names every jobs column and late table the bootstrap adds", async () => {
  const source = await readFile(path.join(process.cwd(), "lib/data.ts"), "utf8");
  const probeStart = source.indexOf("const readiness = await env.DB.prepare(`SELECT");
  assert.ok(probeStart > 0, "readiness probe not found");
  const probe = source.slice(probeStart, source.indexOf("`)", probeStart));
  const jobsProbe = /EXISTS\(SELECT ([^)]*?) FROM jobs LIMIT 0\)/.exec(probe)?.[1] ?? "";
  const probed = new Set(jobsProbe.split(",").map((name) => name.trim()));

  const listStart = source.indexOf("const jobProvenanceColumns = [");
  const listEnd = source.indexOf("] as const;", listStart);
  const columns = [...source.slice(listStart, listEnd).matchAll(/\[\s*"([a-z_]+)",/g)].map((m) => m[1]);
  const lateColumns = columns.slice(columns.indexOf("description"));
  assert.ok(lateColumns.length >= 5, "column list not parsed");
  for (const column of lateColumns) assert.ok(probed.has(column), `probe misses jobs.${column}`);
  for (const column of ["posting_kind", "posting_kind_version"]) {
    assert.ok(lateColumns.includes(column), `bootstrap misses jobs.${column}`);
    assert.ok(probed.has(column), `probe misses jobs.${column}`);
  }

  for (const table of ["job_vectors", "ai_free_usage", "old_job_links"]) {
    assert.match(source, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
    assert.match(probe, new RegExp(`FROM ${table} LIMIT 0`), `probe misses table ${table}`);
  }
});

// D1 refuses results over its size limit; the intelligence views read every job,
// so they must read them without the posting text.
test("intelligence views read every job without the posting text", async () => {
  const route = await readFile(path.join(process.cwd(), "app/api/v1/intelligence/route.ts"), "utf8");
  assert.doesNotMatch(route, /\blistJobs\(/);
  assert.match(route, /listJobsWithoutText\(true\)/);
  const source = await readFile(path.join(process.cwd(), "lib/data.ts"), "utf8");
  assert.match(source, /const intelligenceJobColumns = `/);
  assert.doesNotMatch(source.slice(source.indexOf("const intelligenceJobColumns"), source.indexOf("const INTELLIGENCE_PAGE")), /description/);
});

test("an alias slug from the first word of a name does not confirm a different board", async () => {
  const { boardNameIsCompany } = await import("../lib/ats-slug-probe");
  assert.equal(boardNameIsCompany("Supreme", "Supreme Fencing Lakewood"), false);
  assert.equal(boardNameIsCompany("Acme Robotics, Inc.", "Acme Robotics"), true);
  assert.equal(boardNameIsCompany("Acme Robotics", "Acme Robotics Inc"), true);
});
