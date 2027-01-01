import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import {
  persistCanonicalFailure,
  persistCanonicalSource,
  type CanonicalCompanySource,
} from "../lib/canonical-refresh-store";
import { fetchCanonicalBoard, type NormalizedJob } from "../lib/ats-adapters";
import { prepareSeedJobStatement } from "../lib/job-store";
import type { Job } from "../lib/types";

const source: CanonicalCompanySource = {
  id: "ashby:integration-board",
  companyId: "company-integration",
  provider: "ashby",
  boardId: "integration-board",
};

function job(externalId: string): NormalizedJob {
  return {
    externalId,
    title: `Engineer ${externalId}`,
    roleFamily: "Engineering",
    location: "Remote - US",
    remoteStatus: "Remote",
    employmentType: "Full-time",
    compensation: "See posting",
    canonicalUrl: `https://jobs.ashbyhq.com/integration-board/${externalId}`,
    publishedAt: "2026-07-01T00:00:00.000Z",
    description: "Canonical integration fixture.",
    summary: "Canonical integration fixture.",
  };
}

// Closures need a confirming second clean miss; seed the first one so a
// single persist call below can exercise the closing path.
async function seedFirstMiss(
  database: D1Database, sourceId: string, jobId: string, firstMissAt: string
) {
  await database.prepare(`INSERT INTO fragile_job_misses (
    job_id, source_id, first_miss_at, last_miss_at, clean_miss_count, last_run_id
  ) VALUES (?, ?, ?, ?, 1, 'seeded-first-miss')`).bind(
    jobId, sourceId, firstMissAt, firstMissAt
  ).run();
}

async function boardDatabase(t: { after(work: () => Promise<void>): void }) {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "canonical-refresh-integration" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;

  await database.batch([
    database.prepare(`CREATE TABLE jobs (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      role_family TEXT NOT NULL,
      location TEXT NOT NULL,
      remote_status TEXT NOT NULL,
      employment_type TEXT NOT NULL,
      compensation TEXT NOT NULL,
      canonical_url TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      source_updated_at TEXT,
      published_at TEXT,
      last_verified_at TEXT NOT NULL,
      closed_at TEXT,
      raw_url TEXT NOT NULL,
      discovery_channel TEXT NOT NULL,
      evidence_url TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      snapshot_run_id TEXT NOT NULL,
      linkedin_presence_state TEXT NOT NULL,
      linkedin_evidence_url TEXT,
      linkedin_checked_at TEXT,
      visa_sponsorship TEXT, work_eligibility TEXT, min_years REAL,
      requirements_version INTEGER NOT NULL DEFAULT 0,
      posting_kind TEXT NOT NULL DEFAULT 'role', posting_kind_version INTEGER NOT NULL DEFAULT 0,
      description TEXT,
      summary TEXT NOT NULL,
      CHECK(linkedin_presence_state='unknown' OR (
        linkedin_evidence_url IS NOT NULL AND linkedin_checked_at IS NOT NULL
      )),
      UNIQUE(provider, source_id, external_id)
    )`),
    database.prepare(`CREATE TABLE changes (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      change_type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      source_url TEXT NOT NULL
    )`),
    database.prepare(`CREATE TABLE job_observations (
      id TEXT PRIMARY KEY, job_id TEXT NOT NULL, company_id TEXT NOT NULL,
      provider TEXT NOT NULL, source_id TEXT NOT NULL, external_id TEXT NOT NULL,
      canonical_url TEXT NOT NULL, normalized_canonical_url TEXT NOT NULL,
      title TEXT NOT NULL, location TEXT NOT NULL, employment_type TEXT NOT NULL,
      description TEXT, summary TEXT NOT NULL, published_at TEXT, status TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
      last_verified_at TEXT NOT NULL, closed_at TEXT, raw_url TEXT NOT NULL,
      evidence_url TEXT NOT NULL, parser_version TEXT NOT NULL,
      snapshot_run_id TEXT NOT NULL, match_method TEXT NOT NULL,
      match_score_bps INTEGER NOT NULL,
      UNIQUE(provider, source_id, external_id)
    )`),
    database.prepare(`CREATE TABLE fragile_job_misses (
      job_id TEXT NOT NULL, source_id TEXT NOT NULL, first_miss_at TEXT NOT NULL,
      last_miss_at TEXT NOT NULL, clean_miss_count INTEGER NOT NULL,
      last_run_id TEXT NOT NULL, PRIMARY KEY (job_id, source_id)
    )`),
    database.prepare(`CREATE TABLE company_sources (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      board_id TEXT NOT NULL,
      careers_url TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      discovery_status TEXT NOT NULL DEFAULT 'active',
      first_discovered_at TEXT NOT NULL,
      last_attempted_at TEXT,
      last_successful_at TEXT,
      last_error TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      review_notes TEXT NOT NULL DEFAULT '',
      quarantine_snapshot_id TEXT,
      quarantine_application_id TEXT
    )`),
    database.prepare(`CREATE TABLE canonical_source_snapshots (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('accepted','quarantined')),
      existing_open_count INTEGER NOT NULL,
      observed_open_count INTEGER NOT NULL,
      missing_count INTEGER NOT NULL,
      missing_ratio_bps INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      quarantine_reason TEXT,
      board_id TEXT,
      UNIQUE(run_id, source_id)
    )`),
    database.prepare(`CREATE TABLE canonical_snapshot_members (
      snapshot_id TEXT NOT NULL, external_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('observed','missing','existing')),
      PRIMARY KEY(snapshot_id, external_id, kind)
    )`),
  ]);
  await database.prepare(`INSERT INTO company_sources (
    id, company_id, provider, board_id, careers_url, discovery_status,
    first_discovered_at, last_successful_at
  ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`).bind(
    source.id,
    source.companyId,
    source.provider,
    source.boardId,
    "https://jobs.ashbyhq.com/integration-board",
    "2026-07-01T00:00:00.000Z",
    "2026-07-29T00:00:00.000Z"
  ).run();
  return database;
}

async function addSource(
  database: D1Database, id: string, provider: CanonicalCompanySource["provider"], boardId: string, careersUrl: string
): Promise<CanonicalCompanySource> {
  const added: CanonicalCompanySource = { id, companyId: source.companyId, provider, boardId };
  await database.prepare(`INSERT INTO company_sources (
    id, company_id, provider, board_id, careers_url, discovery_status, first_discovered_at
  ) VALUES (?, ?, ?, ?, ?, 'active', ?)`).bind(
    added.id, added.companyId, added.provider, added.boardId, careersUrl, "2026-07-01T00:00:00.000Z"
  ).run();
  return added;
}

test("D1 quarantine prevents mutation, recovers, and later permits a narrow closure", async (t) => {
  const database = await boardDatabase(t);

  const seedStatements = Array.from({ length: 100 }, (_, index) => {
    const externalId = `existing-${index}`;
    return database.prepare(`INSERT INTO jobs (
      id, company_id, external_id, provider, source_id, title, role_family,
      location, remote_status, employment_type, compensation, canonical_url,
      source, status, first_seen_at, last_seen_at, source_updated_at, published_at,
      last_verified_at, raw_url, discovery_channel, evidence_url, parser_version,
      snapshot_run_id, linkedin_presence_state, summary
    ) VALUES (?, ?, ?, ?, ?, ?, 'Engineering', 'Remote - US', 'Remote',
      'Full-time', 'See posting', ?, 'ashby', 'verified_open', ?, ?, ?, ?, ?, ?,
      'public_ats', ?, 'seed-1.0', 'seed-run', 'unknown', ?)`).bind(
      `job-${externalId}`,
      source.companyId,
      externalId,
      source.provider,
      source.id,
      `Engineer ${index}`,
      `https://jobs.ashbyhq.com/integration-board/${externalId}`,
      "2026-07-01T00:00:00.000Z",
      "2026-07-01T00:00:00.000Z",
      "2026-07-01T00:00:00.000Z",
      "2026-07-01T00:00:00.000Z",
      "2026-07-29T00:00:00.000Z",
      `https://jobs.ashbyhq.com/integration-board/${externalId}`,
      `https://jobs.ashbyhq.com/integration-board/${externalId}`,
      "Canonical integration fixture."
    );
  });
  for (let offset = 0; offset < seedStatements.length; offset += 40) {
    await database.batch(seedStatements.slice(offset, offset + 40));
  }
  await database.prepare(`INSERT INTO job_observations (
    id, job_id, company_id, provider, source_id, external_id, canonical_url,
    normalized_canonical_url, title, location, employment_type, summary,
    published_at, status, first_seen_at, last_seen_at, last_verified_at,
    closed_at, raw_url, evidence_url, parser_version, snapshot_run_id,
    match_method, match_score_bps
  ) SELECT 'observation_' || id, id, company_id, provider, source_id, external_id,
    canonical_url, canonical_url, title, location, employment_type, summary,
    published_at, status, first_seen_at, last_seen_at, last_verified_at,
    closed_at, raw_url, evidence_url, parser_version, snapshot_run_id,
    'backfill', 10000 FROM jobs`).run();

  const adversarialPayload = [
    job("existing-0"),
    ...Array.from({ length: 99 }, (_, index) => job(`replacement-${index}`)),
  ];
  const quarantined = await persistCanonicalSource(
    database,
    source,
    adversarialPayload,
    "2026-07-30T00:00:00.000Z",
    "canonical-quarantine"
  );
  assert.equal(quarantined.status, "quarantined");
  assert.equal(quarantined.observed, 100);
  assert.equal(quarantined.verified, 0);
  assert.equal(quarantined.opened, 0);
  assert.equal(quarantined.closed, 0);

  const afterQuarantine = await database.prepare(`SELECT
    SUM(CASE WHEN status='verified_open' THEN 1 ELSE 0 END) AS openCount,
    SUM(CASE WHEN external_id LIKE 'replacement-%' THEN 1 ELSE 0 END) AS replacementCount
    FROM jobs`).first<{ openCount: number; replacementCount: number }>();
  assert.equal(Number(afterQuarantine?.openCount), 100);
  assert.equal(Number(afterQuarantine?.replacementCount), 0);
  assert.equal(
    Number((await database.prepare("SELECT COUNT(*) AS count FROM changes")
      .first<{ count: number }>())?.count),
    0
  );
  assert.deepEqual(
    await database.prepare(`SELECT status, existing_open_count AS existingOpenCount,
      observed_open_count AS observedOpenCount, missing_count AS missingCount,
      missing_ratio_bps AS missingRatioBps, quarantine_reason AS quarantineReason
      FROM canonical_source_snapshots WHERE run_id='canonical-quarantine'`)
      .first(),
    {
      status: "quarantined",
      existingOpenCount: 100,
      observedOpenCount: 100,
      missingCount: 99,
      missingRatioBps: 9900,
      quarantineReason: "mass_deletion_guard",
    }
  );
  assert.deepEqual(
    await database.prepare(`SELECT discovery_status AS discoveryStatus,
      last_successful_at AS lastSuccessfulAt, consecutive_failures AS consecutiveFailures
      FROM company_sources WHERE id=?`).bind(source.id).first(),
    {
      discoveryStatus: "quarantined",
      lastSuccessfulAt: "2026-07-29T00:00:00.000Z",
      consecutiveFailures: 1,
    }
  );

  const completePayload = Array.from({ length: 100 }, (_, index) => job(`existing-${index}`));
  const recovered = await persistCanonicalSource(
    database,
    source,
    completePayload,
    "2026-07-30T06:00:00.000Z",
    "canonical-recovery"
  );
  assert.equal(recovered.status, "success");
  assert.equal(recovered.opened, 0);
  assert.equal(recovered.closed, 0);
  assert.deepEqual(
    await database.prepare(`SELECT jobs.description,
      job_observations.description AS observationDescription
      FROM jobs JOIN job_observations ON job_observations.job_id=jobs.id
      WHERE jobs.id='job-existing-0'`).first(),
    {
      description: "Canonical integration fixture.",
      observationDescription: "Canonical integration fixture.",
    }
  );
  assert.deepEqual(
    await database.prepare(`SELECT change_type AS changeType, entity_id AS entityId
      FROM changes WHERE change_type='job_updated' AND entity_id='job-existing-0'`).first(),
    { changeType: "job_updated", entityId: "job-existing-0" }
  );
  assert.deepEqual(
    await database.prepare(`SELECT discovery_status AS discoveryStatus,
      last_successful_at AS lastSuccessfulAt, last_error AS lastError,
      consecutive_failures AS consecutiveFailures
      FROM company_sources WHERE id=?`).bind(source.id).first(),
    {
      discoveryStatus: "active",
      lastSuccessfulAt: "2026-07-30T06:00:00.000Z",
      lastError: null,
      consecutiveFailures: 0,
    }
  );

  const narrowPayload = completePayload.slice(0, 99);
  await seedFirstMiss(database, source.id, "job-existing-99", "2026-07-29T23:00:00.000Z");
  const narrowClosure = await persistCanonicalSource(
    database,
    source,
    narrowPayload,
    "2026-07-30T12:00:00.000Z",
    "canonical-narrow-closure"
  );
  assert.equal(narrowClosure.status, "success");
  assert.equal(narrowClosure.closed, 1);
  assert.equal(
    Number((await database.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE status='verified_open'"
    ).first<{ count: number }>())?.count),
    99
  );
  assert.deepEqual(
    (await database.prepare(
      "SELECT status FROM canonical_source_snapshots ORDER BY captured_at"
    ).all<{ status: string }>()).results.map((row) => row.status),
    ["quarantined", "accepted", "accepted"]
  );

  const malformed = await persistCanonicalFailure(
    database,
    source,
    "2026-07-30T18:00:00.000Z",
    "canonical-incomplete",
    new Error("ashby board integration-board returned an incomplete payload")
  );
  assert.equal(malformed.status, "quarantined");
  assert.equal(malformed.quarantineReason, "incomplete_payload");
  assert.equal(malformed.closed, 0);
  assert.equal(
    Number((await database.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE status='verified_open'"
    ).first<{ count: number }>())?.count),
    99
  );
  assert.deepEqual(
    await database.prepare(`SELECT status, existing_open_count AS existingOpenCount,
      observed_open_count AS observedOpenCount, missing_count AS missingCount,
      quarantine_reason AS quarantineReason
      FROM canonical_source_snapshots WHERE run_id='canonical-incomplete'`).first(),
    {
      status: "quarantined",
      existingOpenCount: 99,
      observedOpenCount: 0,
      missingCount: 99,
      quarantineReason: "incomplete_payload",
    }
  );

  const recoveredAgain = await persistCanonicalSource(
    database,
    source,
    narrowPayload,
    "2026-07-31T00:00:00.000Z",
    "canonical-post-parser-recovery"
  );
  assert.equal(recoveredAgain.status, "success");
  assert.equal(recoveredAgain.opened, 0);
  assert.equal(recoveredAgain.closed, 0);
  assert.deepEqual(
    await database.prepare(`SELECT
      last_seen_at AS lastSeenAt, source_updated_at AS sourceUpdatedAt,
      raw_url AS rawUrl, discovery_channel AS discoveryChannel,
      evidence_url AS evidenceUrl, parser_version AS parserVersion,
      snapshot_run_id AS snapshotRunId,
      linkedin_presence_state AS linkedInPresenceState,
      linkedin_evidence_url AS linkedInEvidenceUrl,
      linkedin_checked_at AS linkedInCheckedAt
      FROM jobs WHERE external_id='existing-0'`).first(),
    {
      lastSeenAt: "2026-07-31T00:00:00.000Z",
      sourceUpdatedAt: "2026-07-01T00:00:00.000Z",
      rawUrl: "https://jobs.ashbyhq.com/integration-board/existing-0",
      discoveryChannel: "public_ats",
      evidenceUrl: "https://jobs.ashbyhq.com/integration-board/existing-0",
      parserVersion: "1.0",
      snapshotRunId: "canonical-post-parser-recovery",
      linkedInPresenceState: "unknown",
      linkedInEvidenceUrl: null,
      linkedInCheckedAt: null,
    }
  );
  assert.deepEqual(
    (await database.prepare(
      "SELECT status FROM canonical_source_snapshots ORDER BY captured_at"
    ).all<{ status: string }>()).results.map((row) => row.status),
    ["quarantined", "accepted", "accepted", "quarantined", "accepted"]
  );

  const alternateSource: CanonicalCompanySource = {
    id: "workable:integration-board",
    companyId: source.companyId,
    provider: "workable",
    boardId: "integration-board",
  };
  await database.prepare(`INSERT INTO company_sources (
    id, company_id, provider, board_id, careers_url, discovery_status,
    first_discovered_at
  ) VALUES (?, ?, ?, ?, ?, 'active', ?)`).bind(
    alternateSource.id,
    alternateSource.companyId,
    alternateSource.provider,
    alternateSource.boardId,
    "https://apply.workable.com/integration-board/",
    "2026-07-31T00:00:00.000Z"
  ).run();
  const alternateObservation = {
    ...job("existing-0"),
    externalId: "alternate-existing-0",
    canonicalUrl: "https://apply.workable.com/j/ALTERNATE0/",
  };
  const deduplicated = await persistCanonicalSource(
    database,
    alternateSource,
    [alternateObservation],
    "2026-07-31T01:00:00.000Z",
    "canonical-cross-source"
  );
  assert.equal(deduplicated.opened, 0);
  assert.equal(
    Number((await database.prepare(
      "SELECT COUNT(*) AS count FROM jobs"
    ).first<{ count: number }>())?.count),
    100
  );
  assert.deepEqual(
    await database.prepare(`SELECT COUNT(*) AS observationCount,
      COUNT(DISTINCT job_id) AS canonicalCount
      FROM job_observations WHERE job_id='job-existing-0'`).first(),
    { observationCount: 2, canonicalCount: 1 }
  );
  assert.equal(
    (await database.prepare(`SELECT match_method AS method
      FROM job_observations WHERE provider='workable'`).first<{ method: string }>())?.method,
    "high_confidence"
  );
  await persistCanonicalSource(
    database,
    alternateSource,
    [alternateObservation],
    "2026-07-31T01:30:00.000Z",
    "canonical-cross-source-repeat"
  );
  assert.equal(
    (await database.prepare(`SELECT match_method AS method
      FROM job_observations WHERE provider='workable'`).first<{ method: string }>())?.method,
    "high_confidence"
  );

  await seedFirstMiss(database, source.id, "job-existing-0", "2026-07-30T13:00:00.000Z");
  const primaryDisappeared = await persistCanonicalSource(
    database,
    source,
    narrowPayload.slice(1),
    "2026-07-31T02:00:00.000Z",
    "canonical-primary-disappeared"
  );
  assert.equal(primaryDisappeared.closed, 0);
  assert.equal(
    (await database.prepare(
      "SELECT status FROM jobs WHERE id='job-existing-0'"
    ).first<{ status: string }>())?.status,
    "verified_open"
  );
  assert.deepEqual(
    (await database.prepare(`SELECT provider, status FROM job_observations
      WHERE job_id='job-existing-0' ORDER BY provider`)
      .all<{ provider: string; status: string }>()).results,
    [
      { provider: "ashby", status: "verified_closed" },
      { provider: "workable", status: "verified_open" },
    ]
  );
  assert.deepEqual(
    await database.prepare(`SELECT provider, canonical_url AS canonicalUrl
      FROM jobs WHERE id='job-existing-0'`).first(),
    { provider: "workable", canonicalUrl: "https://apply.workable.com/j/ALTERNATE0/" }
  );
  await seedFirstMiss(database, alternateSource.id, "job-existing-0", "2026-07-30T14:00:00.000Z");
  const allObservationsGone = await persistCanonicalSource(
    database,
    alternateSource,
    [],
    "2026-07-31T03:00:00.000Z",
    "canonical-all-observations-gone"
  );
  assert.equal(allObservationsGone.closed, 1);
  assert.equal(
    (await database.prepare(
      "SELECT status FROM jobs WHERE id='job-existing-0'"
    ).first<{ status: string }>())?.status,
    "verified_closed"
  );
});

test("job provenance migration preserves and truthfully backfills an existing D1 row", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "job-provenance-migration" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  await database.prepare(`CREATE TABLE jobs (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL, external_id TEXT NOT NULL,
    provider TEXT NOT NULL, source_id TEXT NOT NULL, title TEXT NOT NULL,
    role_family TEXT NOT NULL, location TEXT NOT NULL, remote_status TEXT NOT NULL,
    employment_type TEXT NOT NULL, compensation TEXT NOT NULL,
    canonical_url TEXT NOT NULL UNIQUE, source TEXT NOT NULL, status TEXT NOT NULL,
    first_seen_at TEXT NOT NULL, published_at TEXT, last_verified_at TEXT NOT NULL,
    closed_at TEXT, summary TEXT NOT NULL
  )`).run();
  await database.prepare(`INSERT INTO jobs (
    id, company_id, external_id, provider, source_id, title, role_family,
    location, remote_status, employment_type, compensation, canonical_url,
    source, status, first_seen_at, published_at, last_verified_at, summary
  ) VALUES (
    'legacy-job', 'legacy-company', 'legacy-external', 'ashby', 'ashby:legacy',
    'Legacy Engineer', 'Engineering', 'Remote - US', 'Remote', 'Full-time',
    'See posting', 'https://jobs.ashbyhq.com/legacy/legacy-external',
    'ashby', 'verified_open', '2026-07-01T00:00:00.000Z', NULL,
    '2026-07-29T00:00:00.000Z', 'Legacy canonical record.'
  )`).run();

  const migration = await readFile(
    new URL("../drizzle/0005_job_provenance.sql", import.meta.url),
    "utf8"
  );
  for (const statement of migration.split(";").map((value) => value.trim()).filter(Boolean)) {
    await database.prepare(statement).run();
  }
  assert.deepEqual(
    await database.prepare(`SELECT last_seen_at AS lastSeenAt,
      source_updated_at AS sourceUpdatedAt, raw_url AS rawUrl,
      discovery_channel AS discoveryChannel, evidence_url AS evidenceUrl,
      parser_version AS parserVersion, snapshot_run_id AS snapshotRunId,
      linkedin_presence_state AS linkedInPresenceState,
      linkedin_evidence_url AS linkedInEvidenceUrl,
      linkedin_checked_at AS linkedInCheckedAt FROM jobs WHERE id='legacy-job'`).first(),
    {
      lastSeenAt: "2026-07-29T00:00:00.000Z",
      sourceUpdatedAt: null,
      rawUrl: "https://jobs.ashbyhq.com/legacy/legacy-external",
      discoveryChannel: "public_ats",
      evidenceUrl: "https://jobs.ashbyhq.com/legacy/legacy-external",
      parserVersion: "legacy",
      snapshotRunId: "legacy",
      linkedInPresenceState: "unknown",
      linkedInEvidenceUrl: null,
      linkedInCheckedAt: null,
    }
  );
  await assert.rejects(
    database.prepare(
      "UPDATE jobs SET linkedin_presence_state='absent' WHERE id='legacy-job'"
    ).run(),
    /CHECK constraint failed/
  );
  await assert.rejects(
    database.prepare(
      "UPDATE jobs SET linkedin_presence_state='not_observed' WHERE id='legacy-job'"
    ).run(),
    /CHECK constraint failed/
  );
  await database.prepare(`UPDATE jobs SET linkedin_presence_state='not_observed',
    linkedin_evidence_url='https://licensed-evidence.example/check/legacy-job',
    linkedin_checked_at='2026-07-30T00:00:00.000Z' WHERE id='legacy-job'`).run();
  assert.deepEqual(
    await database.prepare(`SELECT linkedin_presence_state AS state,
      linkedin_evidence_url AS evidenceUrl, linkedin_checked_at AS checkedAt
      FROM jobs WHERE id='legacy-job'`).first(),
    {
      state: "not_observed",
      evidenceUrl: "https://licensed-evidence.example/check/legacy-job",
      checkedAt: "2026-07-30T00:00:00.000Z",
    }
  );
  const observationMigration = await readFile(
    new URL("../drizzle/0008_job_observations.sql", import.meta.url),
    "utf8"
  );
  for (
    const statement of observationMigration
      .split(";")
      .map((value) => value.trim())
      .filter(Boolean)
  ) {
    await database.prepare(statement).run();
  }
  const descriptionMigration = await readFile(
    new URL("../drizzle/0014_job_description_fidelity.sql", import.meta.url),
    "utf8"
  );
  for (const statement of descriptionMigration.split(";").map((value) => value.trim()).filter(Boolean)) {
    await database.prepare(statement).run();
  }
  assert.deepEqual(
    await database.prepare(`SELECT job_id AS jobId, provider, source_id AS sourceId,
      external_id AS externalId, canonical_url AS canonicalUrl, status,
      match_method AS matchMethod, match_score_bps AS matchScoreBps
      FROM job_observations WHERE job_id='legacy-job'`).first(),
    {
      jobId: "legacy-job",
      provider: "ashby",
      sourceId: "ashby:legacy",
      externalId: "legacy-external",
      canonicalUrl: "https://jobs.ashbyhq.com/legacy/legacy-external",
      status: "verified_open",
      matchMethod: "backfill",
      matchScoreBps: 10000,
    }
  );

  const seeded: Job = {
    id: "new-seed-job",
    companyId: "seed-company",
    externalId: "new-seed-external",
    provider: "ashby",
    sourceId: "ashby:seed",
    title: "Seed Engineer",
    roleFamily: "Engineering",
    location: "Remote - US",
    remoteStatus: "Remote",
    employmentType: "Full-time",
    compensation: "See posting",
    canonicalUrl: "https://jobs.ashbyhq.com/seed/new-seed-external",
    source: "ashby",
    status: "verified_open",
    firstSeenAt: "2026-07-30T00:00:00.000Z",
    lastSeenAt: "2026-07-30T00:00:00.000Z",
    sourceUpdatedAt: null,
    publishedAt: null,
    lastVerifiedAt: "2026-07-30T00:00:00.000Z",
    closedAt: null,
    rawUrl: "https://jobs.ashbyhq.com/seed/new-seed-external",
    discoveryChannel: "public_ats",
    evidenceUrl: "https://jobs.ashbyhq.com/seed/new-seed-external",
    parserVersion: "seed-1.0",
    snapshotRunId: "seed-run",
    linkedInPresenceState: "unknown",
    linkedInEvidenceUrl: null,
    linkedInCheckedAt: null,
    description: "Production-linked seed statement integration fixture.",
    descriptionAvailable: true,
    descriptionUrl: "https://jobs.ashbyhq.com/seed/new-seed-external",
    summaryTruncated: false,
    summary: "Production-linked seed statement integration fixture.",
  };
  await prepareSeedJobStatement(database, seeded, "ashby", "ashby:seed").run();
  assert.equal(
    Number((await database.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE id='new-seed-job'"
    ).first<{ count: number }>())?.count),
    1
  );
});

test("a later identity-only snapshot does not wipe a stored posting body", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "description-fidelity-retain" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  await database.batch([
    database.prepare(`CREATE TABLE jobs (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, external_id TEXT NOT NULL,
      provider TEXT NOT NULL, source_id TEXT NOT NULL, title TEXT NOT NULL,
      role_family TEXT NOT NULL, location TEXT NOT NULL, remote_status TEXT NOT NULL,
      employment_type TEXT NOT NULL, compensation TEXT NOT NULL,
      canonical_url TEXT NOT NULL UNIQUE, source TEXT NOT NULL, status TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, source_updated_at TEXT,
      published_at TEXT, last_verified_at TEXT NOT NULL, closed_at TEXT,
      raw_url TEXT NOT NULL, discovery_channel TEXT NOT NULL, evidence_url TEXT NOT NULL,
      parser_version TEXT NOT NULL, snapshot_run_id TEXT NOT NULL,
      linkedin_presence_state TEXT NOT NULL DEFAULT 'unknown',
      linkedin_evidence_url TEXT, linkedin_checked_at TEXT,
      visa_sponsorship TEXT, work_eligibility TEXT, min_years REAL,
      requirements_version INTEGER NOT NULL DEFAULT 0,
      posting_kind TEXT NOT NULL DEFAULT 'role', posting_kind_version INTEGER NOT NULL DEFAULT 0,
      description TEXT, summary TEXT NOT NULL
    )`),
    database.prepare(`CREATE TABLE changes (
      id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      change_type TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      occurred_at TEXT NOT NULL, source_url TEXT NOT NULL
    )`),
    database.prepare(`CREATE TABLE job_observations (
      id TEXT PRIMARY KEY, job_id TEXT NOT NULL, company_id TEXT NOT NULL,
      provider TEXT NOT NULL, source_id TEXT NOT NULL, external_id TEXT NOT NULL,
      canonical_url TEXT NOT NULL, normalized_canonical_url TEXT NOT NULL,
      title TEXT NOT NULL, location TEXT NOT NULL, employment_type TEXT NOT NULL,
      description TEXT, summary TEXT NOT NULL, published_at TEXT, status TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
      last_verified_at TEXT NOT NULL, closed_at TEXT, raw_url TEXT NOT NULL,
      evidence_url TEXT NOT NULL, parser_version TEXT NOT NULL,
      snapshot_run_id TEXT NOT NULL, match_method TEXT NOT NULL,
      match_score_bps INTEGER NOT NULL,
      UNIQUE(provider, source_id, external_id)
    )`),
    database.prepare(`CREATE TABLE fragile_job_misses (
      job_id TEXT NOT NULL, source_id TEXT NOT NULL, first_miss_at TEXT NOT NULL,
      last_miss_at TEXT NOT NULL, clean_miss_count INTEGER NOT NULL,
      last_run_id TEXT NOT NULL, PRIMARY KEY (job_id, source_id)
    )`),
    database.prepare(`CREATE TABLE company_sources (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, provider TEXT NOT NULL,
      board_id TEXT NOT NULL, careers_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      discovery_status TEXT NOT NULL DEFAULT 'active', first_discovered_at TEXT NOT NULL,
      last_attempted_at TEXT, last_successful_at TEXT, last_error TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0, review_notes TEXT NOT NULL DEFAULT '',
      quarantine_snapshot_id TEXT, quarantine_application_id TEXT
    )`),
    database.prepare(`CREATE TABLE canonical_source_snapshots (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, source_id TEXT NOT NULL,
      provider TEXT NOT NULL, captured_at TEXT NOT NULL, parser_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('accepted','quarantined')),
      existing_open_count INTEGER NOT NULL, observed_open_count INTEGER NOT NULL,
      missing_count INTEGER NOT NULL, missing_ratio_bps INTEGER NOT NULL,
      fingerprint TEXT NOT NULL, quarantine_reason TEXT, board_id TEXT,
      UNIQUE(run_id, source_id)
    )`),
  ]);
  await database.prepare(`INSERT INTO company_sources (
    id, company_id, provider, board_id, careers_url, discovery_status, first_discovered_at
  ) VALUES (?, ?, ?, ?, ?, 'active', ?)`).bind(
    source.id, source.companyId, source.provider, source.boardId,
    "https://jobs.ashbyhq.com/integration-board", "2026-07-01T00:00:00.000Z"
  ).run();

  const first = {
    ...job("role-1"),
    description: "We sponsor visas. Must be a U.S. person. 3+ years of engineering experience.",
  };
  await persistCanonicalSource(
    database,
    source,
    [first],
    "2026-09-17T00:00:00.000Z",
    "canonical-description-present"
  );
  const emptyLater = {
    ...first,
    description: "",
    summary: "Canonical posting for Engineer role-1.",
  };
  await persistCanonicalSource(
    database,
    source,
    [emptyLater],
    "2026-09-17T02:00:00.000Z",
    "canonical-description-omitted"
  );

  assert.deepEqual(
    await database.prepare(`SELECT description, summary FROM jobs WHERE external_id='role-1'`)
      .first(),
    { description: first.description, summary: first.summary }
  );
  assert.deepEqual(
    await database.prepare(`SELECT visa_sponsorship AS visa, work_eligibility AS eligibility,
      min_years AS years, requirements_version AS version FROM jobs WHERE external_id='role-1'`).first(),
    { visa: "offered", eligibility: "us_persons_only", years: 3, version: 2 }
  );
  assert.deepEqual(
    await database.prepare(
      `SELECT description, summary FROM job_observations WHERE external_id='role-1'`
    ).first(),
    { description: first.description, summary: first.summary }
  );
  assert.equal(
    Number((await database.prepare(
      `SELECT COUNT(*) AS count FROM changes WHERE change_type='job_updated'`
    ).first<{ count: number }>())?.count),
    0
  );

  // Listing dates: published_at keeps the earliest publish date we are given,
  // source_updated_at keeps the latest update (what job sites show as "posted").
  await persistCanonicalSource(database, source,
    [{ ...first, publishedAt: "2026-03-01T00:00:00.000Z", updatedAt: "2026-09-15T00:00:00.000Z" }],
    "2026-09-17T02:20:00.000Z", "listing-dates-earlier-publish");
  await persistCanonicalSource(database, source,
    [{ ...first, publishedAt: "2026-09-16T00:00:00.000Z" }],
    "2026-09-17T02:40:00.000Z", "listing-dates-reset-publish");
  assert.deepEqual(
    await database.prepare(`SELECT published_at, source_updated_at FROM jobs WHERE external_id='role-1'`).first(),
    { published_at: "2026-03-01T00:00:00.000Z", source_updated_at: "2026-09-16T00:00:00.000Z" }
  );
  assert.deepEqual(
    await database.prepare(`SELECT published_at FROM job_observations WHERE external_id='role-1'`).first(),
    { published_at: "2026-03-01T00:00:00.000Z" }
  );
  assert.deepEqual(
    await database.prepare(`SELECT posting_kind AS kind, posting_kind_version AS version FROM jobs WHERE external_id='role-1'`).first(),
    { kind: "role", version: 3 }
  );

  const secondarySource: CanonicalCompanySource = {
    id: "lever:integration-board",
    companyId: source.companyId,
    provider: "lever",
    boardId: "integration-board",
  };
  await database.prepare(`INSERT INTO company_sources (
    id, company_id, provider, board_id, careers_url, discovery_status, first_discovered_at
  ) VALUES (?, ?, ?, ?, ?, 'active', ?)`).bind(
    secondarySource.id, secondarySource.companyId, secondarySource.provider,
    secondarySource.boardId, "https://jobs.lever.co/integration-board",
    "2026-07-01T00:00:00.000Z"
  ).run();
  await persistCanonicalSource(
    database,
    secondarySource,
    [{
      ...emptyLater,
      externalId: "lever-role-1",
      canonicalUrl: first.canonicalUrl,
    }],
    "2026-09-17T03:00:00.000Z",
    "cross-source-description-omitted"
  );
  assert.deepEqual(
    await database.prepare(`SELECT description, summary FROM job_observations
      WHERE provider='lever' AND external_id='lever-role-1'`).first(),
    { description: "", summary: emptyLater.summary }
  );

  const revised = { ...first, description: "Updated canonical posting body.", summary: "Updated canonical posting body." };
  await persistCanonicalSource(
    database,
    source,
    [revised],
    "2026-09-17T04:00:00.000Z",
    "canonical-description-revised"
  );
  assert.equal(
    (await database.prepare(`SELECT description FROM jobs WHERE external_id='role-1'`)
      .first<{ description: string }>())?.description,
    revised.description
  );
});

test("a held board is accepted by itself after three days of reads that miss the same jobs", async (t) => {
  const database = await boardDatabase(t);
  const all = Array.from({ length: 24 }, (_, index) => job(`role-${index}`));
  const check = (jobs: NormalizedJob[], now: string) => persistCanonicalSource(database, source, jobs, now, `run-${now}`);
  const open = async () => Number((await database.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='verified_open'").first<{ n: number }>())?.n);
  assert.equal((await check(all, "2026-08-01T00:00:00.000Z")).opened, 24);
  const few = all.slice(0, 4);
  assert.equal((await check(few, "2026-08-02T00:00:00.000Z")).status, "quarantined");
  // One of the missing jobs comes back in one read: it is not proven gone.
  assert.equal((await check([...few, all[4]], "2026-08-03T00:00:00.000Z")).status, "quarantined");
  assert.equal((await check(few, "2026-08-04T12:00:00.000Z")).status, "quarantined", "three reads, but not three days");
  assert.equal(await open(), 24);
  const accepted = await check(few, "2026-08-05T01:00:00.000Z");
  assert.deepEqual([accepted.status, accepted.closed], ["success", 19]);
  assert.equal(await open(), 5);
  assert.equal((await check(few, "2026-08-05T14:00:00.000Z")).closed, 1, "the last one closes after the normal two misses");
});

test("a board that the provider no longer knows closes its jobs after a week, and only then", async (t) => {
  const database = await boardDatabase(t);
  await persistCanonicalSource(database, source, [job("one"), job("two")], "2026-08-01T00:00:00.000Z", "run-0");
  const fail = (now: string, text: string) => persistCanonicalFailure(database, source, now, `run-${now}`, new Error(text));
  const gone = "ashby board integration-board returned 404";
  for (const day of ["02", "04", "06"]) assert.equal((await fail(`2026-08-${day}T00:00:00.000Z`, gone)).closed, 0);
  assert.equal((await fail("2026-08-07T00:00:00.000Z", gone)).closed, 0, "six days");
  assert.equal((await fail("2026-08-09T00:00:00.000Z", "ashby board integration-board returned 503")).closed, 0, "a fault of the provider proves nothing");
  const closed = await fail("2026-08-10T00:00:00.000Z", gone);
  assert.deepEqual([closed.status, closed.closed], ["failed", 2]);
  assert.equal(Number((await database.prepare("SELECT COUNT(*) AS n FROM changes WHERE change_type='job_closed'").first<{ n: number }>())?.n), 2);
  assert.equal((await fail("2026-08-11T00:00:00.000Z", gone)).closed, 0);
  // The board comes back: its jobs open again.
  assert.equal((await persistCanonicalSource(database, source, [job("one")], "2026-08-12T00:00:00.000Z", "run-back")).opened, 1);
});

test("an expired BambooHR account closes its jobs after a week, and only then", async (t) => {
  const database = await boardDatabase(t);
  const bamboo = await addSource(
    database, "bamboohr:integration-board", "bamboohr", "integration-board",
    "https://integration-board.bamboohr.com/careers"
  );
  const bambooJob = (externalId: string): NormalizedJob => ({
    ...job(externalId),
    canonicalUrl: `https://integration-board.bamboohr.com/careers/${externalId}`,
  });
  await persistCanonicalSource(database, bamboo, [bambooJob("one"), bambooJob("two")], "2026-08-01T00:00:00.000Z", "run-0");
  const fetcher = (async () => Object.defineProperty(
    new Response("<!DOCTYPE html>", { status: 200, headers: { "content-type": "text/html" } }),
    "url", { value: "https://integration-board.bamboohr.com/settings/account/expired.php" }
  )) as typeof fetch;
  const fail = async (now: string) => {
    const error = await fetchCanonicalBoard("bamboohr", bamboo.boardId, fetcher).then(() => null, (caught) => caught);
    assert.ok(error instanceof Error);
    return persistCanonicalFailure(database, bamboo, now, `run-${now}`, error);
  };
  for (const day of ["02", "04", "06"]) assert.equal((await fail(`2026-08-${day}T00:00:00.000Z`)).closed, 0);
  assert.equal((await fail("2026-08-07T23:59:59.000Z")).closed, 0, "six days");
  const closed = await fail("2026-08-08T00:00:01.000Z");
  assert.deepEqual([closed.status, closed.closed], ["failed", 2]);
  assert.equal(
    (await database.prepare("SELECT last_error AS error FROM company_sources WHERE id=?").bind(bamboo.id)
      .first<{ error: string }>())?.error,
    "bamboohr board integration-board account expired"
  );
  assert.equal(
    Number((await database.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='verified_open'")
      .first<{ n: number }>())?.n),
    0
  );
});

test("other BambooHR failures never close jobs, even after a week of failures", async (t) => {
  const database = await boardDatabase(t);
  const bamboo = await addSource(
    database, "bamboohr:integration-board", "bamboohr", "integration-board",
    "https://integration-board.bamboohr.com/careers"
  );
  const bambooJob = (externalId: string): NormalizedJob => ({
    ...job(externalId),
    canonicalUrl: `https://integration-board.bamboohr.com/careers/${externalId}`,
  });
  await persistCanonicalSource(database, bamboo, [bambooJob("one"), bambooJob("two")], "2026-08-01T00:00:00.000Z", "run-0");
  await database.prepare(`UPDATE company_sources SET last_successful_at='2026-08-01T00:00:00.000Z',
    consecutive_failures=10 WHERE id=?`).bind(bamboo.id).run();
  const boardUrl = "https://integration-board.bamboohr.com/careers/list";
  const page = (finalUrl: string, status = 200, body = "<html>not a board</html>") => Object.defineProperty(
    new Response(body, { status, headers: { "content-type": "text/html" } }),
    "url", { value: finalUrl }
  );
  const cases: Array<[string, typeof fetch]> = [
    ["plain 401", (async () => page(boardUrl, 401, "")) as typeof fetch],
    ["plain 403", (async () => page(boardUrl, 403, "")) as typeof fetch],
    ["rate limit", (async () => page(boardUrl, 429, "")) as typeof fetch],
    ["other HTML", (async () => page(boardUrl, 200, "<html>Maintenance</html>")) as typeof fetch],
    ["login page", (async () => page("https://integration-board.bamboohr.com/login.php", 200, "<html>Sign in</html>")) as typeof fetch],
    ["maintenance page", (async () => page("https://integration-board.bamboohr.com/maintenance", 503, "<html>Back soon</html>")) as typeof fetch],
    ["network fault", (async () => { throw new TypeError("network down"); }) as typeof fetch],
  ];
  const now = "2026-08-10T00:00:00.000Z";
  for (const [name, fetcher] of cases) {
    const error = await fetchCanonicalBoard("bamboohr", bamboo.boardId, fetcher).then(() => null, (caught) => caught);
    assert.ok(error instanceof Error, name);
    const result = await persistCanonicalFailure(database, bamboo, now, `run-${name}`, error);
    assert.equal(result.closed, 0, name);
  }
  assert.equal(
    Number((await database.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='verified_open'")
      .first<{ n: number }>())?.n),
    2
  );
});

test("a job that did not change is written once with the time of the check, and ends up the same as after a full write", async (t) => {
  const short = await boardDatabase(t);
  const full = await boardDatabase(t);
  const indexes = [
    ...(await readFile("drizzle/0030_posting_kind.sql", "utf8")).match(/CREATE INDEX[^;]+/g) || [],
    (await readFile("drizzle/0040_job_words.sql", "utf8")).match(/CREATE INDEX[^;]+/)![0],
    "CREATE INDEX jobs_company_idx ON jobs(company_id, status)",
    "CREATE INDEX jobs_source_status_idx ON jobs(provider, source_id, status)",
    "CREATE INDEX job_observations_job_status_idx ON job_observations(job_id, status)",
    "CREATE INDEX job_observations_company_url_idx ON job_observations(company_id, normalized_canonical_url)",
    "CREATE INDEX job_observations_source_status_idx ON job_observations(provider, source_id, status)",
  ];
  const board = Array.from({ length: 60 }, (_, index) => ({ ...job(`role-${index}`), updatedAt: "2026-07-05T00:00:00.000Z" }));
  // One edit of each kind; the other jobs stay as they are.
  const edits: Array<Partial<NormalizedJob>> = [
    { title: "Staff engineer" }, { location: "Boston, MA" }, { compensation: "$150K" },
    { description: "New text. 5+ years of experience." }, { updatedAt: "2026-07-20T00:00:00.000Z" },
    { publishedAt: "2026-06-20T00:00:00.000Z" }, { canonicalUrl: "https://jobs.ashbyhq.com/integration-board/moved" },
  ];
  const edited = board.map((item, index) => ({ ...item, ...edits[index] }));
  const written = async (database: D1Database, work: (counted: D1Database) => Promise<unknown>) => {
    let rows = 0;
    await work({
      prepare: (sql: string) => database.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        const results = await database.batch(statements);
        for (const result of results) rows += result.meta.rows_written;
        return results;
      },
    } as unknown as D1Database);
    return rows;
  };
  const rows: number[] = [];
  for (const database of [short, full]) {
    for (const sql of indexes) await database.prepare(sql).run();
    await persistCanonicalSource(database, source, board, "2026-08-01T00:00:00.000Z", "run-1");
    await seedFirstMiss(database, source.id, "job-seen-again", "2026-08-01T00:00:00.000Z");
    // Another parser version makes every job take the full write.
    if (database === full) await database.prepare("UPDATE jobs SET parser_version='older'").run();
    await database.prepare("UPDATE fragile_job_misses SET job_id=(SELECT id FROM jobs WHERE external_id='role-20')").run();
    rows.push(await written(database, (counted) => persistCanonicalSource(counted, source, edited, "2026-08-02T00:00:00.000Z", "run-2")));
  }
  for (const table of ["jobs", "job_observations", "changes", "fragile_job_misses", "company_sources"]) {
    const read = async (database: D1Database) => (await database.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()).results;
    assert.deepEqual(await read(short), await read(full), table);
  }
  assert.equal((await short.prepare("SELECT COUNT(*) AS n FROM fragile_job_misses").first<{ n: number }>())?.n, 0);
  assert.equal((await short.prepare("SELECT COUNT(*) AS n FROM jobs WHERE last_verified_at='2026-08-02T00:00:00.000Z'").first<{ n: number }>())?.n, 60);
  t.diagnostic(`rows written: ${rows[0]} (short) and ${rows[1]} (full)`);
  assert.ok(rows[0] * 2 < rows[1], `${rows[0]} rows is not clearly less than ${rows[1]}`);
});
