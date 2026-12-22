import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { Miniflare } from "miniflare";
import { countHistory, HISTORY_RUN, importHistory, MAX_HISTORY_ROWS, readHistoryRows, undoHistory, type OldHistoryRow } from "../lib/old-history";

const AUGUST = "2026-08-14T00:00:00.000Z", OCTOBER = "2026-10-01T00:00:00.000Z", DECEMBER = "2026-12-19T00:00:00.000Z";
const row = (id: string, over: Partial<OldHistoryRow> = {}): OldHistoryRow => ({
  id, domain: "acme.com", provider: "ashby", source_id: "ashby:acme", external_id: id, first_seen_at: AUGUST, ...over,
});
const closed = (id: string, over: Partial<OldHistoryRow> = {}) => row(id, {
  closed: {
    title: `Role ${id}`, role_family: "Other", location: "New York", remote_status: "Remote", employment_type: "Full-time",
    compensation: "See posting", url: `https://jobs.ashbyhq.com/acme/${id}`, last_seen_at: OCTOBER, source_updated_at: null,
    published_at: null, last_verified_at: OCTOBER, closed_at: OCTOBER, discovery_channel: "public_ats", parser_version: "1.0", summary: "",
    events: [{ id: `open-${id}`, type: "job_opened", at: AUGUST }, { id: `close-${id}`, type: "job_closed", at: OCTOBER }],
  }, ...over,
});

test("old history adds closed jobs and earlier dates, never reopens or closes a job, and can be undone", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "history" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  const columns = ["id", "company_id", "external_id", "provider", "source_id", "title", "role_family", "location", "remote_status",
    "employment_type", "compensation", "canonical_url", "source", "status", "first_seen_at", "last_seen_at", "source_updated_at",
    "published_at", "last_verified_at", "closed_at", "raw_url", "discovery_channel", "evidence_url", "parser_version", "snapshot_run_id", "summary"];
  const have = (id: string, external: string, status: string) => db.prepare(`INSERT INTO jobs (id, company_id, external_id, provider, source_id, title,
    canonical_url, status, first_seen_at, snapshot_run_id) VALUES (?, 'a', ?, 'ashby', 'ashby:acme-inc', 'Role', ?, ?, ?, 'canonical_1')`)
    .bind(id, external, `https://jobs.ashbyhq.com/acme-inc/${external}`, status, DECEMBER);
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT PRIMARY KEY, domain TEXT)"),
    db.prepare(`CREATE TABLE jobs (${columns.map((name) => name === "id" ? "id TEXT PRIMARY KEY" : `${name} TEXT`).join(", ")}, UNIQUE(canonical_url), UNIQUE(provider, source_id, external_id))`),
    db.prepare("CREATE TABLE job_observations (job_id TEXT, first_seen_at TEXT)"),
    db.prepare(`CREATE TABLE changes (id TEXT PRIMARY KEY, entity_type TEXT, entity_id TEXT, change_type TEXT, title TEXT,
      description TEXT, occurred_at TEXT, source_url TEXT)`),
    db.prepare("INSERT INTO companies VALUES ('a', 'acme.com')"),
    have("open-here", "p1", "verified_open"),
    have("open-here-closed-there", "p2", "verified_open"),
    db.prepare(`INSERT INTO job_observations VALUES ('open-here', '${DECEMBER}')`),
    db.prepare(`INSERT INTO changes VALUES ('e1', 'job', 'open-here', 'job_opened', 'Role opened', '', '${DECEMBER}', '')`),
  ]);
  const dump = async () => JSON.stringify(await db.batch(["jobs", "job_observations", "changes"].map((table) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY 1`))).then((all) => all.map((one) => one.results)));
  const before = await dump();
  const rows = readHistoryRows([row("old-p1", { external_id: "p1" }), closed("old-p2", { external_id: "p2" }), closed("gone"),
    closed("no-company", { domain: "unknown.com" }), row("old-open-not-here")])!;

  assert.deepEqual(await countHistory(db, rows), { dates: 2, jobs: 1 });
  assert.equal(await dump(), before, "a check writes nothing");
  assert.deepEqual(await importHistory(db, rows), { dates: 2, jobs: 1, events: 2 });
  const jobs = (await db.prepare("SELECT id, status, first_seen_at, snapshot_run_id FROM jobs ORDER BY id").all()).results;
  assert.deepEqual(jobs, [
    { id: "gone", status: "verified_closed", first_seen_at: AUGUST, snapshot_run_id: HISTORY_RUN },
    { id: "open-here", status: "verified_open", first_seen_at: AUGUST, snapshot_run_id: "canonical_1" },
    { id: "open-here-closed-there", status: "verified_open", first_seen_at: AUGUST, snapshot_run_id: "canonical_1" },
  ]);
  assert.equal(await db.prepare("SELECT occurred_at FROM changes WHERE id='e1'").first("occurred_at"), AUGUST);
  assert.equal(await db.prepare("SELECT first_seen_at FROM job_observations").first("first_seen_at"), AUGUST);

  const after = await dump();
  assert.deepEqual(await importHistory(db, rows), { dates: 0, jobs: 0, events: 0 });
  assert.equal(await dump(), after, "a second import changes nothing");
  assert.deepEqual(await undoHistory(db), { dates: 2, events: 2, jobs: 1 });
  assert.equal(await dump(), before, "undo gives the data from before");
});

test("the saved history passes the import check", async () => {
  const rows = gunzipSync(await readFile("data/old-job-history.jsonl.gz")).toString().split("\n").map((line) => JSON.parse(line));
  for (let start = 0; start < rows.length; start += MAX_HISTORY_ROWS) assert.ok(readHistoryRows(rows.slice(start, start + MAX_HISTORY_ROWS)), `rows from ${start}`);
  assert.equal(rows.filter((item) => item.closed).length, 6_499);
  assert.equal(readHistoryRows([row("x", { first_seen_at: "yesterday" })]), null);
});
