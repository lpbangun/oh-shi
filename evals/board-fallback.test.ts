import { readYcPagesInTests } from "../lib/yc-jobs";
import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { addYcFallbackSources } from "../lib/board-fallback";
import { YC_SOURCE_KIND } from "../lib/startup-directory";

const NOW = "2026-12-21T04:00:00.000Z";

readYcPagesInTests();

test("companies with no open jobs get their YC jobs page as an extra board, once", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "board-fallback" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT PRIMARY KEY, domain TEXT)"),
    db.prepare("CREATE TABLE jobs (id TEXT PRIMARY KEY, company_id TEXT, status TEXT)"),
    db.prepare(`CREATE TABLE startup_domain_evidence (canonical_domain TEXT, source_kind TEXT,
      source_id TEXT, evidence_url TEXT)`),
    db.prepare(`CREATE TABLE company_sources (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, provider TEXT NOT NULL, board_id TEXT NOT NULL,
      careers_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      discovery_status TEXT NOT NULL DEFAULT 'active', first_discovered_at TEXT NOT NULL,
      review_notes TEXT NOT NULL DEFAULT '', UNIQUE(provider, board_id))`),
  ]);
  await db.batch([
    // empty: wrong/empty ashby board, YC slug known -> gets yc source
    db.prepare("INSERT INTO companies VALUES ('c-empty', 'empty.com')"),
    db.prepare(`INSERT INTO company_sources (id, company_id, provider, board_id, careers_url, first_discovered_at)
      VALUES ('ashby:wrong', 'c-empty', 'ashby', 'wrong', 'x', '2026-12-01')`),
    db.prepare("INSERT INTO startup_domain_evidence VALUES ('empty.com', ?, 'yc:empty-co', 'u')").bind(YC_SOURCE_KIND),
    // hiring: has open jobs -> untouched
    db.prepare("INSERT INTO companies VALUES ('c-hiring', 'hiring.com')"),
    db.prepare("INSERT INTO jobs VALUES ('j1', 'c-hiring', 'verified_open')"),
    db.prepare("INSERT INTO startup_domain_evidence VALUES ('hiring.com', ?, 'yc:hiring', 'u')").bind(YC_SOURCE_KIND),
    // no YC evidence -> untouched
    db.prepare("INSERT INTO companies VALUES ('c-noyc', 'noyc.com')"),
  ]);
  const added = await addYcFallbackSources(db, NOW);
  assert.deepEqual(added, [{ companyId: "c-empty", sourceId: "yc:empty-co", slug: "empty-co" }]);
  const source = await db.prepare("SELECT provider, board_id AS boardId, enabled, careers_url AS url FROM company_sources WHERE id='yc:empty-co'").first();
  assert.deepEqual(source, { provider: "yc", boardId: "empty-co", enabled: 1, url: "https://www.ycombinator.com/companies/empty-co/jobs" });
  assert.deepEqual(await addYcFallbackSources(db, NOW), []);
});
