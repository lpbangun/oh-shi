import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import type { NormalizedJob } from "../lib/ats-adapters";
import {
  boardContentHash,
  CHECK_TIERS,
  chooseCheckTier,
  nextCheckAfterFailure,
  isRateLimitedError,
  RATE_LIMITED_MAX_HOURS,
  nextCheckAt,
} from "../lib/refresh-schedule";
import { checkScheduledSource, selectDueSources } from "../lib/refresh-schedule-store";

const NOW = "2026-12-19T12:00:00.000Z";
const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * 86_400_000).toISOString();
const hours = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 3_600_000;

function job(externalId: string, title = `Engineer ${externalId}`): NormalizedJob {
  return {
    externalId,
    title,
    roleFamily: "Engineering",
    location: "Remote - US",
    remoteStatus: "Remote",
    employmentType: "Full-time",
    compensation: "See posting",
    canonicalUrl: `https://example.test/jobs/${externalId}`,
    publishedAt: "2026-12-01T00:00:00.000Z",
    description: "Build things.",
    summary: "Build things.",
  };
}

test("tiers follow raises, recent changes, new boards and quiet time", () => {
  const base = { now: NOW, openJobCount: 3 };
  assert.equal(chooseCheckTier({ ...base, latestFundingDate: daysAgo(60), lastChangedAt: daysAgo(200) }), "hot");
  assert.equal(chooseCheckTier({ ...base, lastChangedAt: daysAgo(3), firstDiscoveredAt: daysAgo(300) }), "hot");
  assert.equal(chooseCheckTier({ ...base, firstDiscoveredAt: daysAgo(5) }), "hot");
  assert.equal(chooseCheckTier({ ...base, lastChangedAt: daysAgo(20), firstDiscoveredAt: daysAgo(300) }), "normal");
  assert.equal(chooseCheckTier({ ...base, lastChangedAt: daysAgo(45), firstDiscoveredAt: daysAgo(300) }), "quiet");
  assert.equal(chooseCheckTier({ ...base, lastChangedAt: daysAgo(120), firstDiscoveredAt: daysAgo(300) }), "dormant");
  assert.equal(chooseCheckTier({ ...base, openJobCount: 0, lastChangedAt: daysAgo(45), firstDiscoveredAt: daysAgo(300) }), "dormant");
  // Never seen to change: judged by when the board was found.
  assert.equal(chooseCheckTier({ ...base, firstDiscoveredAt: daysAgo(40) }), "quiet");
  // An old raise does not keep a board hot.
  assert.equal(chooseCheckTier({ ...base, latestFundingDate: daysAgo(200), lastChangedAt: daysAgo(45), firstDiscoveredAt: daysAgo(300) }), "quiet");
});

test("next check lands within 15% of the tier interval and spreads boards out", () => {
  const seen = new Set<string>();
  for (const tier of Object.keys(CHECK_TIERS) as Array<keyof typeof CHECK_TIERS>) {
    for (let index = 0; index < 50; index += 1) {
      const next = nextCheckAt(tier, `greenhouse:board-${index}`, NOW);
      const gap = hours(NOW, next);
      assert.ok(gap >= CHECK_TIERS[tier] * 0.85 - 1e-9 && gap <= CHECK_TIERS[tier] * 1.15 + 1e-9, `${tier} ${gap}`);
      if (tier === "hot") seen.add(next);
    }
  }
  assert.ok(seen.size > 40, "jitter should spread boards across different times");
  assert.equal(nextCheckAt("hot", "a", NOW), nextCheckAt("hot", "a", NOW));
});

test("failed boards back off and are capped at a week", () => {
  const first = hours(NOW, nextCheckAfterFailure(1, "x", NOW));
  const third = hours(NOW, nextCheckAfterFailure(3, "x", NOW));
  const tenth = hours(NOW, nextCheckAfterFailure(10, "x", NOW));
  assert.ok(first >= 4 * 0.85 && first <= 4 * 1.15);
  assert.ok(third >= 16 * 0.85 && third <= 16 * 1.15);
  assert.ok(tenth <= CHECK_TIERS.dormant * 1.15);
});

test("rate-limited boards (429) never back off past 12 hours", () => {
  const fifteenth = hours(NOW, nextCheckAfterFailure(15, "yc:keye", NOW, true));
  assert.ok(fifteenth <= RATE_LIMITED_MAX_HOURS * 1.15);
  assert.equal(isRateLimitedError("yc board keye returned 429"), true);
  assert.equal(isRateLimitedError("greenhouse board x returned 404"), false);
});

test("only the provider's own gone answer counts as a gone board", async () => {
  const { isGoneBoardError } = await import("../lib/refresh-schedule");
  for (const message of [
    "ashby board x returned 404",
    "ashby board x returned 410",
    "bamboohr board x account expired",
    "bamboohr board x account suspended",
    "bamboohr board x account not found",
  ]) assert.equal(isGoneBoardError(message), true, message);
  for (const message of [
    "ashby board x returned 401",
    "ashby board x returned 403",
    "ashby board x returned 429",
    "ashby board x returned 503",
    "bamboohr board x returned 401",
    "bamboohr board x account expired extra",
    "Unexpected token '<' is not valid JSON",
    "",
  ]) assert.equal(isGoneBoardError(message), false, message);
});

test("content hash ignores order but sees any written field change", () => {
  const a = [job("1"), job("2")];
  assert.equal(boardContentHash(a), boardContentHash([job("2"), job("1")]));
  assert.notEqual(boardContentHash(a), boardContentHash([job("1"), job("2", "Staff Engineer 2")]));
  assert.notEqual(boardContentHash(a), boardContentHash([job("1")]));
  assert.notEqual(boardContentHash(a), boardContentHash([job("1"), { ...job("2"), location: "New York, NY" }]));
  assert.match(boardContentHash([]), /^v2:[0-9a-f]{16}:0$/);
});

test("D1: only due boards are picked, unchanged boards skip job writes, failures back off", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "refresh-schedule" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  await database.batch([
    database.prepare(`CREATE TABLE companies (id TEXT PRIMARY KEY, latest_funding_date TEXT)`),
    database.prepare(`CREATE TABLE fragile_job_misses (
      job_id TEXT NOT NULL, source_id TEXT NOT NULL, first_miss_at TEXT NOT NULL,
      last_miss_at TEXT NOT NULL, clean_miss_count INTEGER NOT NULL,
      last_run_id TEXT NOT NULL, PRIMARY KEY (job_id, source_id)
    )`),
    database.prepare(`CREATE TABLE company_sources (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, provider TEXT NOT NULL, board_id TEXT NOT NULL,
      careers_url TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
      discovery_status TEXT NOT NULL DEFAULT 'active', first_discovered_at TEXT NOT NULL,
      last_attempted_at TEXT, last_successful_at TEXT, last_error TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT, last_changed_at TEXT, check_tier TEXT, next_check_at TEXT
    )`),
    database.prepare(`INSERT INTO companies VALUES ('acme', NULL), ('later', NULL), ('broken', NULL)`),
    database.prepare(`INSERT INTO company_sources (id, company_id, provider, board_id, first_discovered_at, content_hash)
      VALUES ('recruitee:acme', 'acme', 'recruitee', 'acme', ?, ?)`).bind(daysAgo(200), boardContentHash([])),
    database.prepare(`INSERT INTO company_sources (id, company_id, provider, board_id, first_discovered_at, next_check_at)
      VALUES ('recruitee:later', 'later', 'recruitee', 'later', ?, ?)`).bind(daysAgo(200), "2026-12-20T00:00:00.000Z"),
    database.prepare(`INSERT INTO company_sources (id, company_id, provider, board_id, first_discovered_at, next_check_at)
      VALUES ('recruitee:broken', 'broken', 'recruitee', 'broken', ?, ?)`).bind(daysAgo(200), daysAgo(1)),
  ]);

  const due = await selectDueSources(database, NOW, 10);
  assert.deepEqual(due.map((source) => source.id).sort(), ["recruitee:acme", "recruitee:broken"]);

  const acme = due.find((source) => source.id === "recruitee:acme")!;
  // No jobs tables exist here: reaching the full persist path would throw.
  const unchanged = await checkScheduledSource(database, acme, NOW, "run-1",
    async () => Response.json({ offers: [] }));
  assert.equal(unchanged.status, "success");
  assert.equal(unchanged.unchanged, true);
  const acmeRow = await database.prepare(`SELECT check_tier as tier, next_check_at as next,
    last_successful_at as ok FROM company_sources WHERE id='recruitee:acme'`).first<{ tier: string; next: string; ok: string }>();
  assert.equal(acmeRow?.tier, "dormant");
  assert.equal(acmeRow?.ok, NOW);
  assert.ok(hours(NOW, acmeRow!.next) > 24 * 2.5);

  const broken = due.find((source) => source.id === "recruitee:broken")!;
  const failed = await checkScheduledSource(database, broken, NOW, "run-1",
    async () => new Response("bad request", { status: 400 }));
  assert.equal(failed.status, "failed");
  const brokenRow = await database.prepare(`SELECT next_check_at as next, consecutive_failures as failures
    FROM company_sources WHERE id='recruitee:broken'`).first<{ next: string; failures: number }>();
  assert.equal(brokenRow?.failures, 1);
  const gap = hours(NOW, brokenRow!.next);
  assert.ok(gap >= 4 * 0.85 && gap <= 4 * 1.15, `failure retry gap ${gap}`);

  const after = await selectDueSources(database, NOW, 10);
  assert.equal(after.length, 0);
});
