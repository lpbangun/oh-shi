import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";

test("data fix points same-name companies away from another company's board", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "shared-careers" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.prepare("CREATE TABLE companies (id TEXT PRIMARY KEY, domain TEXT NOT NULL, careers_url TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE company_sources (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, provider TEXT NOT NULL, careers_url TEXT NOT NULL, enabled INTEGER NOT NULL)").run();
  await db.batch([
    db.prepare("INSERT INTO companies VALUES ('a', 'rivet.design', 'https://jobs.ashbyhq.com/rivet')"),
    db.prepare("INSERT INTO companies VALUES ('b', 'rivet.dev', 'https://jobs.ashbyhq.com/rivet/')"),
    db.prepare("INSERT INTO companies VALUES ('c', 'mosaic.inc', 'https://jobs.ashbyhq.com/mosaic')"),
    db.prepare("INSERT INTO companies VALUES ('d', 'mosaic.so', 'https://jobs.ashbyhq.com/mosaic')"),
    db.prepare("INSERT INTO company_sources VALUES ('ashby:rivet', 'a', 'ashby', 'https://jobs.ashbyhq.com/rivet', 1)"),
    db.prepare("INSERT INTO company_sources VALUES ('yc:rivet', 'b', 'yc', 'https://www.ycombinator.com/companies/rivet/jobs', 1)"),
    db.prepare("INSERT INTO company_sources VALUES ('ashby:mosaic', 'd', 'ashby', 'https://jobs.ashbyhq.com/mosaic', 1)"),
  ]);
  await db.prepare(await readFile("scripts/sql/fix-shared-careers-url.sql", "utf8")).run();
  const rows = (await db.prepare("SELECT id, careers_url AS url FROM companies ORDER BY id").all<{ id: string; url: string }>()).results;
  assert.deepEqual(rows, [
    { id: "a", url: "https://jobs.ashbyhq.com/rivet" },
    { id: "b", url: "https://www.ycombinator.com/companies/rivet/jobs" },
    { id: "c", url: "https://mosaic.inc/" },
    { id: "d", url: "https://jobs.ashbyhq.com/mosaic" },
  ]);
});
