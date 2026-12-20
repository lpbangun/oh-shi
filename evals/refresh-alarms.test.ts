import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import type { SourceRefreshResult } from "../lib/canonical-refresh-store";
import {
  BROKEN_BOARD_FAILURES,
  checkCanaries,
  idleRunAlarms,
  newlyBrokenBoards,
} from "../lib/refresh-alarms";
import type { ScheduledSource } from "../lib/refresh-schedule-store";

const NOW = "2026-12-20T12:00:00.000Z";

test("a canary board that errors or returns no jobs raises an alarm", async () => {
  const broken = async () => new Response("gone", { status: 404 });
  const brokenAlarms = await checkCanaries([{ provider: "greenhouse", boardId: "stripe" }], broken);
  assert.equal(brokenAlarms.length, 1);
  assert.equal(brokenAlarms[0].code, "canary_failed");
  assert.match(brokenAlarms[0].detail, /greenhouse:stripe failed/);

  const empty = async () => Response.json({ jobs: [], meta: { total: 0 } });
  const emptyAlarms = await checkCanaries([{ provider: "greenhouse", boardId: "stripe" }], empty);
  assert.equal(emptyAlarms.length, 1);
  assert.equal(emptyAlarms[0].code, "canary_failed");
});

test("a board alarms once, on the run it reaches the broken threshold", () => {
  const source = (id: string, consecutiveFailures: number) => ({
    id, companyId: `c-${id}`, provider: "greenhouse", boardId: id,
    contentHash: null, lastChangedAt: null, firstDiscoveredAt: null,
    consecutiveFailures, latestFundingDate: null,
  }) as ScheduledSource;
  const failed = (sourceId: string): SourceRefreshResult => ({
    sourceId, companyId: `c-${sourceId}`, provider: "greenhouse", status: "failed",
    observed: 0, verified: 0, opened: 0, closed: 0, error: "HTTP 500",
  });
  const sources = [
    source("first-failure", 0),
    source("crossing", BROKEN_BOARD_FAILURES - 1),
    source("already-broken", BROKEN_BOARD_FAILURES + 3),
  ];
  const alarms = newlyBrokenBoards(sources, sources.map((item) => failed(item.id)));
  assert.deepEqual(alarms.map((alarm) => alarm.code), ["board_broken"]);
  assert.match(alarms[0].detail, /^crossing failed/);
});

test("a run with nothing due is red when no board exists or none was checked in 24h", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "refresh-alarms" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  await database.prepare(`CREATE TABLE company_sources (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, enabled INTEGER NOT NULL,
    last_attempted_at TEXT
  )`).run();
  assert.deepEqual((await idleRunAlarms(database, NOW)).map((a) => a.code), ["no_boards_configured"]);

  await database.prepare(`INSERT INTO company_sources VALUES
    ('greenhouse:a', 'greenhouse', 1, '2026-12-19T00:00:00.000Z')`).run();
  assert.deepEqual((await idleRunAlarms(database, NOW)).map((a) => a.code), ["scheduler_stalled"]);

  await database.prepare(`UPDATE company_sources SET last_attempted_at='2026-12-20T08:00:00.000Z'`).run();
  assert.deepEqual(await idleRunAlarms(database, NOW), []);
});
