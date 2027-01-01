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

test("hybrid roles are not labelled remote, and companies get a board status", async () => {
  const { workplaceLabel } = await import("../lib/ats-adapters");
  const { deriveDiscoveryStatus } = await import("../lib/pipeline-status");
  assert.equal(workplaceLabel("Hybrid", true, "San Francisco"), "Hybrid");
  assert.equal(workplaceLabel("", true, "New York (Hybrid)"), "Hybrid");
  assert.equal(workplaceLabel("OnSite", false, "Austin"), "On-site");
  assert.equal(workplaceLabel("Remote", true, "Remote - US"), "Remote");
  assert.equal(workplaceLabel("", true, "Remote - US"), "Remote");
  assert.equal(workplaceLabel("", false, "Boston"), "On-site (inferred)");
  assert.equal(workplaceLabel("", false, "United States"), "See posting");
  assert.equal(workplaceLabel("", false, "USA or Canada"), "See posting");
  assert.equal(workplaceLabel("", false, ""), "See posting");

  const board = (over: Record<string, unknown>) => ({
    sourceId: "s", companyId: "c", provider: "ashby", boardId: "b", enabled: true,
    status: "active", checkTier: null, lastCheckedAt: null, lastSuccessfulAt: null,
    lastChangedAt: null, nextCheckAt: null, consecutiveFailures: 0, lastError: null,
    openJobCount: 1, scheduled: true, ...over,
  });
  assert.equal(deriveDiscoveryStatus([]), "no_board");
  assert.equal(deriveDiscoveryStatus([board({ lastSuccessfulAt: NOW })]), "board_active");
  assert.equal(deriveDiscoveryStatus([board({ lastSuccessfulAt: NOW, consecutiveFailures: 3 })]), "board_failing");
  assert.equal(deriveDiscoveryStatus([board({ status: "quarantined", lastSuccessfulAt: NOW })]), "board_quarantined");
  assert.equal(deriveDiscoveryStatus([board({})]), "board_pending");
});

test("the public boards list says how many open jobs each board still shows", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "public-boards-open-jobs" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  await database.batch([
    database.prepare(`CREATE TABLE company_sources (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, provider TEXT NOT NULL, board_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, discovery_status TEXT NOT NULL DEFAULT 'active',
      check_tier TEXT, last_attempted_at TEXT, last_successful_at TEXT, last_changed_at TEXT,
      next_check_at TEXT, consecutive_failures INTEGER NOT NULL DEFAULT 0, last_error TEXT
    )`),
    database.prepare(`CREATE TABLE job_observations (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, source_id TEXT NOT NULL, status TEXT NOT NULL
    )`),
    database.prepare(`INSERT INTO company_sources (id, company_id, provider, board_id, last_successful_at, consecutive_failures, last_error)
      VALUES ('bamboohr:fablewick', 'c1', 'bamboohr', 'fablewick', '2026-12-20T00:00:00Z', 5, 'bamboohr board fablewick account expired'),
             ('ashby:other', 'c1', 'ashby', 'other', '2026-12-28T00:00:00Z', 0, NULL)`),
    database.prepare(`INSERT INTO job_observations VALUES
      ('o1', 'bamboohr', 'bamboohr:fablewick', 'verified_closed'),
      ('o2', 'bamboohr', 'bamboohr:fablewick', 'verified_closed'),
      ('o3', 'ashby', 'ashby:other', 'verified_open')`),
  ]);
  const { listPublicBoards } = await import("../lib/pipeline-status");
  const boards = await listPublicBoards(database);
  assert.deepEqual(
    boards.map((board) => [board.sourceId, board.openJobCount]),
    [["ashby:other", 1], ["bamboohr:fablewick", 0]]
  );
});

test("the test canary switches on for 24 hours and then off by itself", async (t) => {
  const { getTestCanary, setTestCanary } = await import("../lib/pipeline-status");
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "test-canary" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  assert.equal((await getTestCanary(database, NOW)).broken, false);
  assert.equal((await setTestCanary(database, true, NOW)).broken, true);
  assert.equal((await getTestCanary(database, "2026-12-21T11:59:00.000Z")).broken, true);
  assert.equal((await getTestCanary(database, "2026-12-21T12:00:01.000Z")).broken, false);
  await setTestCanary(database, true, NOW);
  assert.equal((await setTestCanary(database, false, NOW)).broken, false);
});

test("bare-remote roles naming another region are dropped; workplace is read from the posting", async () => {
  const { isNorthAmericaEligible } = await import("../lib/job-normalization");
  const { workplaceLabel } = await import("../lib/ats-adapters");
  assert.equal(isNorthAmericaEligible({ title: "Head of Compliance & MLRO (UAE)", location: "Remote", isRemote: true }), false);
  assert.equal(isNorthAmericaEligible({ title: "Account Executive, EMEA", location: "Remote", isRemote: true }), false);
  assert.equal(isNorthAmericaEligible({ title: "Staff Engineer", location: "Remote", isRemote: true }), true);
  assert.equal(workplaceLabel("", false, "New York, NY", "We work in the office three days a week in the office."), "On-site");
  assert.equal(workplaceLabel("", false, "New York, NY", "This is a hybrid role based in NYC."), "Hybrid");
  assert.equal(workplaceLabel("", false, "United States", "We are a remote-first company."), "Remote");
  assert.equal(workplaceLabel("", false, "Remote - US", ""), "Remote");
  assert.equal(workplaceLabel("", false, "Boston", "Build things."), "On-site (inferred)");
  assert.equal(workplaceLabel("", false, "United States", "Build things."), "See posting");
});

test("the public alarm self-test fires on every bad input", async () => {
  const { idleAlarmsFrom, runStatusFor } = await import("../lib/refresh-alarms");
  assert.equal(runStatusFor(idleAlarmsFrom(0, null, NOW), "success"), "failed");
  assert.equal(runStatusFor(idleAlarmsFrom(5, "2026-12-17T00:00:00.000Z", NOW), "success"), "failed");
  assert.equal(runStatusFor(idleAlarmsFrom(5, "2026-12-20T10:00:00.000Z", NOW), "success"), "success");
});

test("checks to one host are spaced out and rate-limited providers are capped per run", async () => {
  const { HostPacer, applyProviderCaps } = await import("../lib/host-pacer");
  let clock = 0;
  const starts: Array<[string, number]> = [];
  const pacer = new HostPacer(
    { yc: 1_500 },
    async (ms) => { clock += ms; },
    () => clock
  );
  await Promise.all([
    pacer.run("yc", async () => { starts.push(["yc", clock]); }),
    pacer.run("yc", async () => { starts.push(["yc", clock]); }),
    pacer.run("yc", async () => { starts.push(["yc", clock]); }),
  ]);
  const ycStarts = starts.filter(([host]) => host === "yc").map(([, at]) => at);
  assert.ok(ycStarts[1] - ycStarts[0] >= 1_500 && ycStarts[2] - ycStarts[1] >= 1_500, String(ycStarts));

  const sources = [
    ...Array.from({ length: 20 }, (_, i) => ({ provider: "yc", id: `yc${i}` })),
    ...Array.from({ length: 5 }, (_, i) => ({ provider: "ashby", id: `a${i}` })),
  ];
  const capped = applyProviderCaps(sources, { yc: 12 });
  assert.equal(capped.filter((s) => s.provider === "yc").length, 12);
  assert.equal(capped.filter((s) => s.provider === "ashby").length, 5);
});

test("a throttled board (HTTP 429) does not count as broken", async () => {
  const { newlyBrokenBoards, BROKEN_BOARD_FAILURES: limit } = await import("../lib/refresh-alarms");
  const source = { id: "yc:acme", companyId: "c", provider: "yc", boardId: "acme",
    contentHash: null, lastChangedAt: null, firstDiscoveredAt: null,
    consecutiveFailures: limit - 1, latestFundingDate: null } as ScheduledSource;
  const result = (error: string): SourceRefreshResult => ({ sourceId: "yc:acme", companyId: "c",
    provider: "yc", status: "failed", observed: 0, verified: 0, opened: 0, closed: 0, error });
  assert.equal(newlyBrokenBoards([source], [result("yc board acme returned 429")]).length, 0);
  assert.equal(newlyBrokenBoards([source], [result("yc board acme returned 500")]).length, 1);
});

test("greenhouse custom workplace fields set the remote tag", async () => {
  const { normalizeGreenhouse } = await import("../lib/ats-adapters");
  const job = (metadata: unknown[]) => normalizeGreenhouse({ jobs: [{
    id: 1, title: "Engineer", location: { name: "Boston, MA" }, metadata,
    absolute_url: "https://boards.greenhouse.io/x/jobs/1", updated_at: "2026-12-01T00:00:00Z", content: "Build things.",
  }] })[0]?.remoteStatus;
  assert.equal(job([{ name: "Workplace Type", value: "Hybrid" }]), "Hybrid");
  assert.equal(job([{ name: "Location Type", value: ["On-site"] }]), "On-site");
  assert.equal(job([{ name: "Remote Eligible", value: "Yes" }]), "Remote");
  assert.equal(job([]), "On-site (inferred)");
});

test("the timer keeps its own time, and only old refresh runs go away", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "timer-runs" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  const { forgetOldRefreshRuns, lastTimerRuns, recordTimerRun } = await import("../lib/pipeline-status");
  await recordTimerRun(database, "github-52337980709-1-canonical", NOW);
  assert.deepEqual(await lastTimerRuns(database), { boards: null, discovery: null }, "GitHub's refresh is not the timer");
  await recordTimerRun(database, "cron-boards-1798300000000", NOW);
  assert.deepEqual(await lastTimerRuns(database), { boards: NOW, discovery: null });

  await database.prepare(`CREATE TABLE refresh_runs (run_key TEXT PRIMARY KEY, requested_at TEXT NOT NULL,
    completed_at TEXT, status TEXT NOT NULL, http_status INTEGER, response_json TEXT)`).run();
  const add = (key: string, at: string) => database.prepare("INSERT INTO refresh_runs (run_key, requested_at, status) VALUES (?, ?, 'completed')").bind(key, at);
  await database.batch([
    ...Array.from({ length: 60 }, (_, index) => add(`old-${index}`, "2026-11-01T00:00:00.000Z")),
    add("29-days", "2026-11-21T12:00:00.000Z"), add("new", NOW),
  ]);
  assert.equal(await forgetOldRefreshRuns(database, NOW), 50);
  assert.equal(await forgetOldRefreshRuns(database, NOW), 10);
  assert.equal(await forgetOldRefreshRuns(database, NOW), 0);
  assert.equal(Number((await database.prepare("SELECT COUNT(*) AS n FROM refresh_runs").first<{ n: number }>())?.n), 2);
});

test("the Worker sends one email a day while GitHub is silent, and none before", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "silence-mail" },
  });
  t.after(() => miniflare.dispose());
  const DB = await miniflare.getD1Database("DB") as unknown as D1Database;
  const { recordTimerRun } = await import("../lib/pipeline-status");
  const { mailWhenGitHubIsSilent } = await import("../lib/silence-mail");
  const sent: Array<{ to: string; text: string }> = [];
  let broken = false;
  const ALARM_MAIL = { send: async (message: { to: string; text: string }) => { if (broken) throw new Error("E_SENDER_DOMAIN_NOT_CONFIGURED"); sent.push(message); } };
  const env = { DB, ALARM_MAIL, ALARM_MAIL_TO: "owner@example.com" };
  const at = (hour: number) => new Date(Date.parse(NOW) + hour * 3_600_000).toISOString();
  broken = true;
  await assert.rejects(mailWhenGitHubIsSilent(env, NOW));
  broken = false;
  assert.equal(await mailWhenGitHubIsSilent(env, NOW), "tested", "the test email is tried again until it goes out");
  assert.equal(sent.length, 1);
  sent.length = 0;
  assert.equal(await mailWhenGitHubIsSilent(env, NOW), "fine", "no refresh from GitHub is known yet");
  await recordTimerRun(DB, "github-1-canonical", NOW);
  await recordTimerRun(DB, "cron-boards-1798300000000", at(9.5));
  assert.equal(await mailWhenGitHubIsSilent(env, at(8)), "fine");
  assert.equal(await mailWhenGitHubIsSilent({ DB }, at(10)), "off", "not set up");
  broken = true;
  await assert.rejects(mailWhenGitHubIsSilent(env, at(10)));
  broken = false;
  assert.equal(await mailWhenGitHubIsSilent(env, at(10.2)), "sent", "a mail that failed is tried again");
  assert.equal(await mailWhenGitHubIsSilent(env, at(20)), "already sent");
  assert.equal(await mailWhenGitHubIsSilent(env, at(34.3)), "sent");
  assert.equal(sent.length, 2);
  assert.equal(sent[0].to, "owner@example.com");
  await recordTimerRun(DB, "github-2-canonical", at(35));
  assert.equal(await mailWhenGitHubIsSilent(env, at(36)), "fine");
});
