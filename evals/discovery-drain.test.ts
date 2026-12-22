import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import {
  discoveryQueueOrderSql,
  discoveryRunnableSql,
  parseDiscoveryLimit,
} from "../lib/discovery-policy";
import { shouldContinueDrain } from "../lib/refresh-client.mjs";

test("drain loop stop condition", () => {
  const base = { limit: 15, budgetMs: 40 * 60_000, elapsedMs: 60_000, lastIterationMs: 60_000 };
  assert.deepEqual(shouldContinueDrain({ ...base, processed: 15, iterations: 1 }),
    { continue: true, reason: "more_work" });
  assert.deepEqual(shouldContinueDrain({ ...base, processed: 0, iterations: 1 }),
    { continue: false, reason: "queue_empty" });
  assert.deepEqual(shouldContinueDrain({ ...base, processed: 7, iterations: 1 }),
    { continue: false, reason: "queue_drained" });
  assert.equal(shouldContinueDrain({
    ...base, processed: 15, elapsedMs: 39 * 60_000 + 30_000,
  }).reason, "time_budget");
  assert.equal(shouldContinueDrain({ ...base, processed: 15, iterations: 200 }).reason, "max_iterations");
  assert.equal(shouldContinueDrain({
    ...base, processed: 15, consecutiveFailures: 3,
  }).reason, "repeated_failures");
  // A single failed iteration keeps going: its processed count is stale.
  assert.equal(shouldContinueDrain({
    ...base, processed: 0, consecutiveFailures: 1,
  }).continue, true);
});

test("discovery limit parameter is bounded 1..40", () => {
  assert.equal(parseDiscoveryLimit(null), null);
  assert.equal(parseDiscoveryLimit("15"), 15);
  assert.equal(parseDiscoveryLimit("40"), 40);
  for (const bad of ["0", "41", "-1", "abc", "1.5"]) {
    assert.ok(Number.isNaN(parseDiscoveryLimit(bad)), bad);
  }
});

test("probe_blocked rows requeue under a new pipeline version and sort after never-attempted", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "discovery-drain-order" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.prepare(`CREATE TABLE discovery_queue (
    id TEXT PRIMARY KEY, normalized_domain TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL, first_discovered_at TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT,
    discovery_version TEXT, last_attempted_at TEXT, last_outcome TEXT, last_error TEXT
  )`).run();
  await db.prepare(`CREATE TABLE startup_domain_evidence (
    canonical_domain TEXT NOT NULL, permission_status TEXT NOT NULL
  )`).run();
  await db.prepare(`CREATE TABLE discovery_candidate_reviews (
    candidate_id TEXT NOT NULL, status TEXT NOT NULL
  )`).run();
  const rows: Array<[string, string, number, string, string | null, string | null]> = [
    // id, first discovered, attempts, status, version, outcome
    ["never-old", "2026-01-01T00:00:00.000Z", 0, "discovered", null, null],
    ["never-new", "2026-09-01T00:00:00.000Z", 0, "discovered", null, null],
    ["blocked-old-version", "2026-02-01T00:00:00.000Z", 1, "needs_review", "v1", "probe_blocked"],
    ["blocked-current", "2026-02-02T00:00:00.000Z", 1, "needs_review", "v2", "probe_blocked"],
    ["other-old-version", "2026-08-01T00:00:00.000Z", 1, "needs_review", "v1", "no_ats_detected"],
    ["blocked-newer", "2026-03-01T00:00:00.000Z", 1, "needs_review", "v1", "probe_blocked"],
  ];
  for (const [id, first, attempts, status, version, outcome] of rows) {
    await db.prepare(`INSERT INTO discovery_queue (id, normalized_domain, status,
      first_discovered_at, attempt_count, discovery_version, last_outcome)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, `${id}.example`, status, first, attempts, version, outcome).run();
    await db.prepare(`INSERT INTO startup_domain_evidence VALUES (?, 'permitted')`)
      .bind(`${id}.example`).run();
  }
  const ordered = await db.prepare(`SELECT q.id FROM discovery_queue q
    WHERE ${discoveryRunnableSql("q")}
    ORDER BY ${discoveryQueueOrderSql("q")}`)
    .bind("v2", "2026-09-15T11:00:00.000Z", "2026-09-15T12:00:00.000Z")
    .all<{ id: string }>();
  assert.deepEqual(ordered.results.map((row) => row.id), [
    "never-new", "never-old",
    "blocked-newer", "blocked-old-version",
    "other-old-version",
  ]);
  // Current-version blocked rows stay parked until the pipeline version changes.
  assert.ok(!ordered.results.some((row) => row.id === "blocked-current"));
});
