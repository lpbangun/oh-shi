import { POSTING_KIND_VERSION, postingKind } from "./posting-kind";
import { REQUIREMENTS_VERSION, requirementBindings } from "./job-requirements";
import { PAY_UNKNOWN } from "./pay-range";
import {
  ATS_ADAPTER_VERSION,
  type NormalizedJob,
} from "./ats-adapters";
import { STRUCTURED_CAREER_ADAPTER_VERSION } from "./structured-career-page";
import {
  changeEventId,
  planCanonicalClosures,
  snapshotFingerprint,
  stableIdentityHash,
} from "./ingestion-core";
import {
  normalizeCanonicalJobUrl,
  selectCanonicalJobMatch,
  type CanonicalJobCandidate,
} from "./job-canonicalization";
import { retainCanonicalPostingBody } from "./job-normalization";
import type { AtsProvider } from "./source-registry";

// Close-after-two-misses rule. Structured career pages are fragile HTML, so
// they wait a full day between misses; ATS feeds wait 12 hours. A first miss
// older than ten days (longer than the dormant 7-day check) starts over.
export const MISS_CONFIRM_GAP_MS = 12 * 3_600_000;
export const STRUCTURED_MISS_CONFIRM_GAP_MS = 24 * 3_600_000;
export const MISS_STALE_AFTER_MS = 10 * 86_400_000;

export function missConfirmGapMs(provider: string) {
  return provider === "structured" ? STRUCTURED_MISS_CONFIRM_GAP_MS : MISS_CONFIRM_GAP_MS;
}

// A held board (most of its jobs went away at once) used to wait for a person. It is
// accepted by itself when complete reads over three days all miss the same jobs.
export const HOLD_ACCEPT_AFTER_MS = 72 * 3_600_000;
export const HOLD_MIN_READS = 3;
// The provider says that the board does not exist (404 or 410): after a week of only such
// answers, the employer no longer lists its jobs there.
export const GONE_ACCEPT_AFTER_MS = 7 * 86_400_000;
export const GONE_MIN_FAILURES = 4;

/** The jobs that every held read since the last good check missed; null while the hold is too young. */
async function missedInEveryHeldRead(database: D1Database, sourceId: string, now: string) {
  const held = await database.prepare(`SELECT COUNT(*) AS reads, MIN(captured_at) AS first
    FROM canonical_source_snapshots WHERE source_id=?1 AND status='quarantined'
      AND quarantine_reason='mass_deletion_guard'
      AND captured_at > COALESCE((SELECT last_successful_at FROM company_sources WHERE id=?1), '')`)
    .bind(sourceId).first<{ reads: number; first: string | null }>();
  if (!held?.first || held.reads < HOLD_MIN_READS ||
    Date.parse(now) - Date.parse(held.first) < HOLD_ACCEPT_AFTER_MS) return null;
  const missed = await database.prepare(`SELECT member.external_id AS externalId
    FROM canonical_source_snapshots snap JOIN canonical_snapshot_members member
      ON member.snapshot_id=snap.id AND member.kind='missing'
    WHERE snap.source_id=? AND snap.status='quarantined'
      AND snap.quarantine_reason='mass_deletion_guard' AND snap.captured_at >= ?
    GROUP BY member.external_id HAVING COUNT(DISTINCT snap.id)=?`)
    .bind(sourceId, held.first, held.reads).all<{ externalId: string }>();
  return new Set(missed.results.map((row) => row.externalId));
}

export type CanonicalCompanySource = {
  id: string;
  companyId: string;
  provider: AtsProvider;
  boardId: string;
};

export type SourceRefreshResult = {
  sourceId: string;
  companyId: string;
  provider: AtsProvider;
  status: "success" | "failed" | "quarantined";
  snapshotId?: string;
  observed: number;
  verified: number;
  opened: number;
  closed: number;
  error?: string;
  quarantineReason?: string;
  // True when the board's content hash matched the last check, so no job
  // rows were read or written.
  unchanged?: boolean;
};

function stableJobId(source: CanonicalCompanySource, externalId: string) {
  const identity = `${source.provider}\u0000${source.boardId}\u0000${externalId}`;
  const safe = `${source.provider}_${source.boardId}_${externalId}`
    .replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 140);
  return `job_${safe}_${stableIdentityHash(identity)}`;
}

function observationId(source: CanonicalCompanySource, externalId: string) {
  const identity = `${source.provider}\u0000${source.id}\u0000${externalId}`;
  const safe = `${source.provider}_${source.id}_${externalId}`
    .replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 130);
  return `observation_${safe}_${stableIdentityHash(identity)}`;
}

// D1 limits each Worker invocation to 1000 queries; a single canonical board
// can emit hundreds of per-job statements. Chunking keeps large boards under
// the limit. The per-job statements are idempotent (ON CONFLICT upserts,
// INSERT OR IGNORE changes, replayable stable IDs), so a mid-chunk failure
// converges on the next refresh rather than leaving divergent state.
async function batchInChunks(
  database: D1Database,
  statements: D1PreparedStatement[],
  size = 50
) {
  for (let index = 0; index < statements.length; index += size) {
    await database.batch(statements.slice(index, index + size));
  }
}

const parserVersionFor = (provider: AtsProvider) =>
  provider === "structured"
    ? `structured-${STRUCTURED_CAREER_ADAPTER_VERSION}`
    : ATS_ADAPTER_VERSION;

const discoveryChannelFor = (provider: AtsProvider) =>
  provider === "structured" ? "first_party_career_page" : "public_ats";

// These two mirror the SET lists of the full writes below: a column added there belongs here too.
type StoredPosting = {
  title: string; location: string; employmentType: string; canonicalUrl: string;
  description: string | null; summary: string; publishedAt?: string | null; parserVersion?: string;
};
const samePosting = (stored: StoredPosting, posting: NormalizedJob, parserVersion: string) =>
  stored.title === posting.title && stored.location === posting.location &&
  stored.employmentType === posting.employmentType && stored.canonicalUrl === posting.canonicalUrl &&
  stored.description === posting.description && stored.summary === posting.summary &&
  stored.parserVersion === parserVersion &&
  // The full write moves the date of publication only back in time.
  (!posting.publishedAt || Boolean(stored.publishedAt && stored.publishedAt <= posting.publishedAt));

function storedJobIsSame(
  stored: StoredPosting & {
    roleFamily: string; remoteStatus: string; compensation: string; sourceUpdatedAt?: string | null;
    requirementsVersion?: number | null; postingKindVersion?: number | null;
  },
  posting: NormalizedJob,
  parserVersion: string
) {
  const updatedAt = posting.updatedAt ?? posting.publishedAt;
  return samePosting(stored, posting, parserVersion) &&
    stored.roleFamily === posting.roleFamily && stored.remoteStatus === posting.remoteStatus &&
    stored.compensation === posting.compensation &&
    stored.requirementsVersion === REQUIREMENTS_VERSION && stored.postingKindVersion === POSTING_KIND_VERSION &&
    (!updatedAt || Boolean(stored.sourceUpdatedAt && stored.sourceUpdatedAt >= updatedAt));
}

export async function persistCanonicalSource(
  database: D1Database,
  source: CanonicalCompanySource,
  normalized: NormalizedJob[],
  now: string,
  runId: string
): Promise<SourceRefreshResult> {
  if (!Number.isFinite(Date.parse(now))) throw new Error("Refresh time must be ISO-8601.");
  type ObservationRow = {
    id: string;
    jobId: string;
    provider: AtsProvider;
    sourceId: string;
    externalId: string;
    canonicalUrl: string;
    status: string;
    description: string | null;
    summary: string;
    title: string;
    location: string;
    employmentType: string;
    publishedAt: string | null;
    parserVersion: string;
  };
  const observations = await database.prepare(`SELECT id, job_id as jobId, provider,
    source_id as sourceId, external_id as externalId, canonical_url as canonicalUrl,
    status, description, summary, title, location, employment_type as employmentType,
    published_at as publishedAt, parser_version as parserVersion
    FROM job_observations WHERE company_id=?`)
    .bind(source.companyId)
    .all<ObservationRow>();
  const existing = observations.results
    .filter((item) => item.provider === source.provider && item.sourceId === source.id)
    .map((item) => ({ id: item.jobId, externalId: item.externalId, status: item.status }));
  const currentByExternal = new Map(
    observations.results
      .filter((item) => item.provider === source.provider && item.sourceId === source.id)
      .map((item) => [item.externalId, item])
  );
  const observed = new Set(normalized.map((job) => job.externalId));
  let closurePlan = planCanonicalClosures(existing, [...observed]);
  let provenMissing = new Set<string>();
  if (closurePlan.assessment.status === "quarantined") {
    const missed = await missedInEveryHeldRead(database, source.id, now);
    if (missed?.size) {
      const missing = existing.filter((item) => item.status === "verified_open" && !observed.has(item.externalId));
      provenMissing = missed;
      closurePlan = {
        assessment: { ...closurePlan.assessment, status: "accepted", reason: null },
        closingJobIds: missing.map((item) => item.id),
        closingExternalIds: missing.map((item) => item.externalId),
      };
    }
  }
  const snapshot = closurePlan.assessment;
  const snapshotId = `${runId}:${source.id}`;
  const snapshotStatement = database.prepare(`INSERT INTO canonical_source_snapshots (
    id, run_id, source_id, provider, captured_at, parser_version, status,
    existing_open_count, observed_open_count, missing_count, missing_ratio_bps,
    fingerprint, quarantine_reason, board_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    snapshotId,
    runId,
    source.id,
    source.provider,
    now,
    parserVersionFor(source.provider),
    snapshot.status,
    snapshot.existingOpenCount,
    snapshot.observedOpenCount,
    snapshot.missingCount,
    Math.round(snapshot.missingRatio * 10_000),
    snapshotFingerprint([...observed]),
    snapshot.reason,
    source.boardId
  );
  if (snapshot.status === "quarantined") {
    const error =
      `mass_deletion_guard: ${snapshot.missingCount} of ` +
      `${snapshot.existingOpenCount} previously open jobs disappeared`;
    const open = existing.filter((item) => item.status === "verified_open");
    const missing = open.filter((item) => !observed.has(item.externalId));
    await batchInChunks(database, [
      snapshotStatement,
      ...[...observed].map((externalId) =>
        database.prepare(`INSERT INTO canonical_snapshot_members (
          snapshot_id, external_id, kind
        ) VALUES (?, ?, 'observed')`).bind(snapshotId, externalId)
      ),
      ...missing.map((item) =>
        database.prepare(`INSERT INTO canonical_snapshot_members (
          snapshot_id, external_id, kind
        ) VALUES (?, ?, 'missing')`).bind(snapshotId, item.externalId)
      ),
      ...open.map((item) =>
        database.prepare(`INSERT INTO canonical_snapshot_members (
          snapshot_id, external_id, kind
        ) VALUES (?, ?, 'existing')`).bind(snapshotId, item.externalId)
      ),
      database.prepare(`UPDATE company_sources SET last_attempted_at=?, last_error=?,
        consecutive_failures=consecutive_failures+1,
        discovery_status='quarantined', quarantine_snapshot_id=?,
        quarantine_application_id=NULL WHERE id=?
        AND (last_attempted_at IS NULL OR last_attempted_at <= ?)`)
        .bind(now, error, snapshotId, source.id, now),
    ]);
    return {
      sourceId: source.id,
      companyId: source.companyId,
      provider: source.provider,
      status: "quarantined",
      snapshotId,
      observed: normalized.length,
      verified: 0,
      opened: 0,
      closed: 0,
      error,
      quarantineReason: snapshot.reason || "mass_deletion_guard",
    };
  }

  const statements: D1PreparedStatement[] = [snapshotStatement];
  type CanonicalMaterial = CanonicalJobCandidate & {
    roleFamily: string;
    remoteStatus: string;
    compensation: string;
    description: string | null;
    lastVerifiedAt: string;
    sourceUpdatedAt?: string | null;
    parserVersion?: string;
    requirementsVersion?: number | null;
    postingKindVersion?: number | null;
  };
  const canonical = await database.prepare(`SELECT id, company_id as companyId,
    provider, source_id as sourceId, external_id as externalId,
    canonical_url as canonicalUrl, title, location, employment_type as employmentType,
    role_family as roleFamily, remote_status as remoteStatus, compensation,
    description, summary, published_at as publishedAt, status,
    last_verified_at as lastVerifiedAt, source_updated_at as sourceUpdatedAt,
    parser_version as parserVersion, requirements_version as requirementsVersion,
    posting_kind_version as postingKindVersion
    FROM jobs WHERE company_id=?`)
    .bind(source.companyId)
    .all<CanonicalMaterial>();
  const canonicalById = new Map(canonical.results.map((item) => [item.id, item]));
  const candidates = [...canonical.results];
  for (const observation of observations.results) {
    const primary = canonicalById.get(observation.jobId);
    if (!primary) continue;
    candidates.push({
      ...primary,
      provider: observation.provider,
      sourceId: observation.sourceId,
      externalId: observation.externalId,
      canonicalUrl: observation.canonicalUrl,
    });
  }
  const resolvedJobIds = new Set<string>();
  const openedJobIds = new Set<string>();
  // Jobs that this read found exactly as stored: they get only the time of the check.
  const sameJobs: Array<{ job: string; observation: string }> = [];
  let opened = 0;
  let closed = 0;
  for (const job of normalized) {
    const current = currentByExternal.get(job.externalId);
    const match = current
      ? { jobId: current.jobId, method: "stable_id" as const, score: 1 }
      : selectCanonicalJobMatch(
        { companyId: source.companyId, provider: source.provider, sourceId: source.id },
        job,
        candidates
      );
    const id = match?.jobId || stableJobId(source, job.externalId);
    const primary = canonicalById.get(id);
    if (primary && primary.lastVerifiedAt > now) continue;
    const ownsCanonical = primary &&
      primary.provider === source.provider &&
      primary.sourceId === source.id &&
      primary.externalId === job.externalId;
    const posting = retainCanonicalPostingBody(
      job,
      (current?.description || "").trim() ? current : ownsCanonical ? primary : null
    );
    const wasOpen = primary?.status === "verified_open";
    if (current?.jobId === id && ownsCanonical && wasOpen &&
      storedJobIsSame(primary, posting, parserVersionFor(source.provider)) &&
      samePosting(current, posting, parserVersionFor(source.provider))) {
      sameJobs.push({ job: id, observation: current.id });
      resolvedJobIds.add(id);
      continue;
    }
    if (!primary) {
      statements.push(database.prepare(`INSERT OR IGNORE INTO jobs (
        id, company_id, external_id, provider, source_id, title, role_family, location,
        remote_status, employment_type, compensation, canonical_url, source, status,
        first_seen_at, last_seen_at, source_updated_at, published_at, last_verified_at,
        closed_at, raw_url, discovery_channel, evidence_url, parser_version,
        snapshot_run_id, linkedin_presence_state, linkedin_evidence_url,
        linkedin_checked_at, description, summary,
        visa_sponsorship, work_eligibility, min_years, requirements_version,
        posting_kind, posting_kind_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified_open', ?, ?, ?, ?, ?,
        NULL, ?, ?, ?, ?, ?, 'unknown', NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
          id, source.companyId, posting.externalId, source.provider, source.id, posting.title,
          posting.roleFamily, posting.location, posting.remoteStatus, posting.employmentType,
          posting.compensation, posting.canonicalUrl, source.provider, now, now,
          posting.updatedAt ?? posting.publishedAt, posting.publishedAt, now, posting.canonicalUrl,
          discoveryChannelFor(source.provider), posting.canonicalUrl,
          parserVersionFor(source.provider), runId, posting.description, posting.summary,
          ...requirementBindings(posting.description),
          postingKind(posting.title), POSTING_KIND_VERSION
        ));
      const added: CanonicalMaterial = {
        id,
        companyId: source.companyId,
        provider: source.provider,
        sourceId: source.id,
        externalId: posting.externalId,
        canonicalUrl: posting.canonicalUrl,
        title: posting.title,
        location: posting.location,
        employmentType: posting.employmentType,
        description: posting.description,
        summary: posting.summary,
        publishedAt: posting.publishedAt,
        status: "verified_open",
        roleFamily: posting.roleFamily,
        remoteStatus: posting.remoteStatus,
        compensation: posting.compensation,
        lastVerifiedAt: now,
      };
      canonicalById.set(id, added);
      candidates.push(added);
    } else if (ownsCanonical) {
      const materialBefore = [primary.title, primary.roleFamily, primary.location,
        primary.remoteStatus, primary.employmentType, primary.compensation,
        primary.canonicalUrl, primary.description, primary.summary];
      const materialAfter = [posting.title, posting.roleFamily, posting.location,
        posting.remoteStatus, posting.employmentType, posting.compensation,
        posting.canonicalUrl, posting.description, posting.summary];
      // Reading pay the posting already stated is our gain, not the employer's edit.
      const payFilledOnly = primary.compensation === PAY_UNKNOWN &&
        materialBefore.every((value, index) => index === 5 || value === materialAfter[index]);
      if (!payFilledOnly && materialBefore.some((value, index) => value !== materialAfter[index])) {
        const changed = ["title", "roleFamily", "location", "remoteStatus",
          "employmentType", "compensation", "canonicalUrl", "description", "summary"]
          .filter((_, index) => materialBefore[index] !== materialAfter[index]);
        statements.push(database.prepare(`INSERT OR IGNORE INTO changes (
          id, entity_type, entity_id, change_type, title, description, occurred_at, source_url
        ) VALUES (?, 'job', ?, 'job_updated', ?, ?, ?, ?)`).bind(
          changeEventId("update", id, `${runId}\u0000${materialAfter.join("\u0000")}`),
          id, `${posting.title} updated`, `Material fields changed: ${changed.join(", ")}.`,
          now, posting.canonicalUrl
        ));
      }
      statements.push(database.prepare(`UPDATE jobs SET title=?, role_family=?,
        location=?, remote_status=?, employment_type=?, compensation=?,
        canonical_url=?, status='verified_open', last_seen_at=?,
        source_updated_at=CASE WHEN ? IS NULL THEN source_updated_at
          WHEN source_updated_at IS NULL OR ? > source_updated_at THEN ? ELSE source_updated_at END,
        published_at=CASE WHEN ? IS NULL THEN published_at
          WHEN published_at IS NULL OR published_at = '' OR ? < published_at THEN ? ELSE published_at END,
        last_verified_at=?, closed_at=NULL,
        raw_url=?, discovery_channel=?, evidence_url=?, parser_version=?,
        snapshot_run_id=?, description=?, summary=?, visa_sponsorship=?, work_eligibility=?,
        min_years=?, requirements_version=?, posting_kind=?, posting_kind_version=? WHERE id=?`).bind(
          posting.title, posting.roleFamily, posting.location, posting.remoteStatus,
          posting.employmentType, posting.compensation, posting.canonicalUrl, now,
          posting.updatedAt ?? posting.publishedAt, posting.updatedAt ?? posting.publishedAt,
          posting.updatedAt ?? posting.publishedAt,
          posting.publishedAt, posting.publishedAt, posting.publishedAt, now,
          posting.canonicalUrl,
          discoveryChannelFor(source.provider), posting.canonicalUrl,
          parserVersionFor(source.provider), runId, posting.description, posting.summary,
          ...requirementBindings(posting.description),
          postingKind(posting.title), POSTING_KIND_VERSION, id
        ));
    } else {
      statements.push(database.prepare(`UPDATE jobs SET status='verified_open',
        last_seen_at=?, last_verified_at=?, closed_at=NULL WHERE id=?`)
        .bind(now, now, id));
    }
    const method = match?.method || "new";
    statements.push(database.prepare(`INSERT INTO job_observations (
      id, job_id, company_id, provider, source_id, external_id, canonical_url,
      normalized_canonical_url, title, location, employment_type, description, summary,
      published_at, status, first_seen_at, last_seen_at, last_verified_at,
      closed_at, raw_url, evidence_url, parser_version, snapshot_run_id,
      match_method, match_score_bps
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified_open', ?, ?, ?,
      NULL, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, source_id, external_id) DO UPDATE SET
      job_id=excluded.job_id, company_id=excluded.company_id,
      canonical_url=excluded.canonical_url,
      normalized_canonical_url=excluded.normalized_canonical_url,
      title=excluded.title, location=excluded.location,
      employment_type=excluded.employment_type, description=excluded.description,
      summary=excluded.summary,
      published_at=CASE WHEN excluded.published_at IS NULL THEN job_observations.published_at
        WHEN job_observations.published_at IS NULL OR job_observations.published_at = ''
          OR excluded.published_at < job_observations.published_at THEN excluded.published_at
        ELSE job_observations.published_at END,
      status='verified_open', last_seen_at=excluded.last_seen_at,
      last_verified_at=excluded.last_verified_at, closed_at=NULL,
      raw_url=excluded.raw_url, evidence_url=excluded.evidence_url,
      parser_version=excluded.parser_version,
      snapshot_run_id=excluded.snapshot_run_id`).bind(
        current?.id || observationId(source, job.externalId),
        id, source.companyId, source.provider, source.id, posting.externalId,
        posting.canonicalUrl, normalizeCanonicalJobUrl(posting.canonicalUrl), posting.title,
        posting.location, posting.employmentType, posting.description, posting.summary,
        posting.publishedAt,
        now, now, now, posting.canonicalUrl, posting.canonicalUrl,
        parserVersionFor(source.provider), runId, method,
        Math.round((match?.score || 1) * 10_000)
      ));
    resolvedJobIds.add(id);
    // A job seen again cancels any pending miss.
    statements.push(database.prepare(
      "DELETE FROM fragile_job_misses WHERE job_id=? AND source_id=?"
    ).bind(id, source.id));
    if (!wasOpen && !openedJobIds.has(id)) {
      openedJobIds.add(id);
      opened += 1;
      statements.push(database.prepare(`INSERT OR IGNORE INTO changes (
        id, entity_type, entity_id, change_type, title, description, occurred_at, source_url
      ) VALUES (?, 'job', ?, 'job_opened', ?, ?, ?, ?)`).bind(
        changeEventId("open", id, runId), id, `${job.title} opened`,
        `Canonical ${source.provider} posting verified open.`, now, job.canonicalUrl
      ));
    }
  }

  for (let index = 0; index < sameJobs.length; index += 500) {
    const part = sameJobs.slice(index, index + 500);
    const jobIds = JSON.stringify(part.map((item) => item.job));
    statements.push(
      database.prepare(`UPDATE jobs SET last_seen_at=?, last_verified_at=?, snapshot_run_id=?
        WHERE id IN (SELECT value FROM json_each(?))`).bind(now, now, runId, jobIds),
      database.prepare(`UPDATE job_observations SET last_seen_at=?, last_verified_at=?, snapshot_run_id=?
        WHERE id IN (SELECT value FROM json_each(?))`)
        .bind(now, now, runId, JSON.stringify(part.map((item) => item.observation))),
      // A job seen again cancels any pending miss.
      database.prepare(`DELETE FROM fragile_job_misses
        WHERE source_id=? AND job_id IN (SELECT value FROM json_each(?))`).bind(source.id, jobIds)
    );
  }

  // Absence is meaningful only after the adapter validates a complete
  // authoritative response. Callers must never invoke this for partial data.
  const closingExternalIds = new Set(closurePlan.closingExternalIds);
  // Every provider closes a job only after two clean misses at least
  // MISS_CONFIRM_GAP_MS apart; one empty or glitchy response never closes.
  const fragileMisses = closurePlan.closingExternalIds.length > 0
    ? await database.prepare(`SELECT job_id as jobId, first_miss_at as firstMissAt,
        last_miss_at as lastMissAt, clean_miss_count as cleanMissCount,
        last_run_id as lastRunId FROM fragile_job_misses WHERE source_id=?`)
      .bind(source.id)
      .all<{
        jobId: string;
        firstMissAt: string;
        lastMissAt: string;
        cleanMissCount: number;
        lastRunId: string;
      }>()
    : { results: [] };
  const fragileByJob = new Map(fragileMisses.results.map((miss) => [miss.jobId, miss]));
  const actualClosures: typeof existing = [];
  for (const job of existing) {
    if (!closingExternalIds.has(job.externalId)) continue;
    if (!provenMissing.has(job.externalId)) {
      const miss = fragileByJob.get(job.id);
      if (miss?.lastRunId === runId) continue;
      const elapsed = miss ? Date.parse(now) - Date.parse(miss.firstMissAt) : 0;
      if (!miss || elapsed > MISS_STALE_AFTER_MS) {
        statements.push(database.prepare(`INSERT INTO fragile_job_misses (
          job_id, source_id, first_miss_at, last_miss_at, clean_miss_count, last_run_id
        ) VALUES (?, ?, ?, ?, 1, ?)
        ON CONFLICT(job_id, source_id) DO UPDATE SET
          first_miss_at=excluded.first_miss_at, last_miss_at=excluded.last_miss_at,
          clean_miss_count=1, last_run_id=excluded.last_run_id`).bind(
          job.id, source.id, now, now, runId
        ));
        continue;
      }
      if (elapsed < missConfirmGapMs(source.provider)) {
        statements.push(database.prepare(`UPDATE fragile_job_misses SET
          last_miss_at=?, clean_miss_count=clean_miss_count+1, last_run_id=?
          WHERE job_id=? AND source_id=?`).bind(now, runId, job.id, source.id));
        continue;
      }
      statements.push(database.prepare(
        "DELETE FROM fragile_job_misses WHERE job_id=? AND source_id=?"
      ).bind(job.id, source.id));
    }
    actualClosures.push(job);
  }
  const closingObservationKeys = new Set(
    actualClosures.map((item) => `${source.provider}\n${source.id}\n${item.externalId}`)
  );
  const activeAfterRefresh = new Map<string, number>();
  for (const observation of observations.results) {
    if (observation.status !== "verified_open") continue;
    const key = `${observation.provider}\n${observation.sourceId}\n${observation.externalId}`;
    if (closingObservationKeys.has(key)) continue;
    activeAfterRefresh.set(
      observation.jobId,
      (activeAfterRefresh.get(observation.jobId) || 0) + 1
    );
  }
  for (const id of resolvedJobIds) {
    activeAfterRefresh.set(id, Math.max(1, activeAfterRefresh.get(id) || 0));
  }
  const canonicalClosures = new Set<string>();
  for (const job of actualClosures) {
    statements.push(database.prepare(`UPDATE job_observations
      SET status='verified_closed', closed_at=?, last_verified_at=?
      WHERE provider=? AND source_id=? AND external_id=?`)
      .bind(now, now, source.provider, source.id, job.externalId));
    if ((activeAfterRefresh.get(job.id) || 0) > 0) {
      const preferred = observations.results
        .filter((item) => {
          const key = `${item.provider}\n${item.sourceId}\n${item.externalId}`;
          return item.jobId === job.id && item.status === "verified_open" &&
            !closingObservationKeys.has(key);
        })
        .sort((left, right) =>
          `${left.provider}:${left.sourceId}:${left.externalId}`.localeCompare(
            `${right.provider}:${right.sourceId}:${right.externalId}`
          )
        )[0];
      if (preferred) {
        statements.push(database.prepare(`UPDATE jobs SET provider=?, source_id=?,
          external_id=?, canonical_url=?, source=?, raw_url=?, evidence_url=? WHERE id=?`)
          .bind(preferred.provider, preferred.sourceId, preferred.externalId,
            preferred.canonicalUrl, preferred.provider, preferred.canonicalUrl,
            preferred.canonicalUrl, job.id));
      }
      continue;
    }
    if (canonicalClosures.has(job.id)) continue;
    canonicalClosures.add(job.id);
    closed += 1;
    statements.push(database.prepare(`UPDATE jobs SET status='verified_closed',
      closed_at=?, last_verified_at=? WHERE id=?`)
      .bind(now, now, job.id));
    statements.push(database.prepare(`INSERT OR IGNORE INTO changes (
      id, entity_type, entity_id, change_type, title, description, occurred_at, source_url
    ) SELECT ?, 'job', id, 'job_closed', title || ' closed', ?,
      ?, canonical_url FROM jobs WHERE id=?`).bind(
      changeEventId("close", job.id, runId),
      source.provider === "structured"
        ? "First-party career source omitted this role in two clean snapshots 24–48 hours apart."
        : `Canonical ${source.provider} source no longer lists this role.`,
      now,
      job.id
    ));
  }

  statements.push(database.prepare(`UPDATE company_sources SET
    last_attempted_at=CASE WHEN last_attempted_at IS NULL OR ? > last_attempted_at THEN ? ELSE last_attempted_at END,
    last_successful_at=CASE WHEN last_successful_at IS NULL OR ? > last_successful_at THEN ? ELSE last_successful_at END,
    last_error=NULL, consecutive_failures=0,
    discovery_status='active', quarantine_snapshot_id=NULL,
    quarantine_application_id=NULL WHERE id=? AND (last_attempted_at IS NULL OR last_attempted_at <= ?)`)
    .bind(now, now, now, now, source.id, now));
  await batchInChunks(database, statements);
  return {
    sourceId: source.id,
    companyId: source.companyId,
    provider: source.provider,
    status: "success",
    snapshotId,
    observed: normalized.length,
    verified: normalized.length,
    opened,
    closed,
  };
}

function unsafeSnapshotReason(error: unknown) {
  if (error instanceof SyntaxError) return "parser_error";
  const message = error instanceof Error ? error.message : String(error);
  if (/incomplete payload/i.test(message)) return "incomplete_payload";
  if (/unexpected (?:end|token)|json parse|invalid json/i.test(message)) {
    return "parser_error";
  }
  return null;
}

/** Closes the jobs that only a board that no longer exists shows. Jobs seen at another source stay open. */
async function closeJobsOfGoneBoard(
  database: D1Database, source: CanonicalCompanySource, now: string, runId: string, message: string
) {
  // A career page can move inside the same site, so only the provider's own answer counts.
  if (source.provider === "structured" || !/ returned (404|410)$/.test(message)) return 0;
  const board = await database.prepare(`SELECT last_successful_at AS good, consecutive_failures AS failures
    FROM company_sources WHERE id=?`).bind(source.id).first<{ good: string | null; failures: number }>();
  if (!board?.good || board.failures + 1 < GONE_MIN_FAILURES ||
    Date.parse(now) - Date.parse(board.good) < GONE_ACCEPT_AFTER_MS) return 0;
  const jobs = (await database.prepare(`SELECT DISTINCT job_id AS id FROM job_observations AS seen
    WHERE provider=? AND source_id=? AND status='verified_open' AND NOT EXISTS (
      SELECT 1 FROM job_observations other WHERE other.job_id=seen.job_id
        AND other.source_id<>seen.source_id AND other.status='verified_open')`)
    .bind(source.provider, source.id).all<{ id: string }>()).results;
  if (!jobs.length) return 0;
  await batchInChunks(database, jobs.flatMap(({ id }) => [
    database.prepare(`INSERT OR IGNORE INTO changes (
      id, entity_type, entity_id, change_type, title, description, occurred_at, source_url
    ) SELECT ?, 'job', id, 'job_closed', title || ' closed', ?, ?, canonical_url
      FROM jobs WHERE id=? AND status='verified_open'`).bind(changeEventId("close", id, runId),
        `The ${source.provider} board of the employer no longer exists.`, now, id),
    database.prepare(`UPDATE jobs SET status='verified_closed', closed_at=?, last_verified_at=?
      WHERE id=? AND status='verified_open'`).bind(now, now, id),
    // Last, so that a stop in the middle is finished by the next check.
    database.prepare(`UPDATE job_observations SET status='verified_closed', closed_at=?, last_verified_at=?
      WHERE job_id=? AND source_id=?`).bind(now, now, id, source.id),
  ]));
  return jobs.length;
}

export async function persistCanonicalFailure(
  database: D1Database,
  source: CanonicalCompanySource,
  now: string,
  runId: string,
  error: unknown
): Promise<SourceRefreshResult> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  const quarantineReason = unsafeSnapshotReason(error);
  if (!quarantineReason) {
    const closed = await closeJobsOfGoneBoard(database, source, now, runId, message);
    await database.prepare(`UPDATE company_sources SET last_attempted_at=?, last_error=?,
      consecutive_failures=consecutive_failures+1 WHERE id=?
      AND (last_attempted_at IS NULL OR last_attempted_at <= ?)`)
      .bind(now, message, source.id, now).run();
    return {
      sourceId: source.id,
      companyId: source.companyId,
      provider: source.provider,
      status: "failed",
      observed: 0,
      verified: 0,
      opened: 0,
      closed,
      error: message,
    };
  }

  const existing = await database.prepare(`SELECT COUNT(*) AS count FROM job_observations
    WHERE provider=? AND source_id=? AND status='verified_open'`)
    .bind(source.provider, source.id)
    .first<{ count: number }>();
  const existingOpenCount = Number(existing?.count || 0);
  const snapshotId = `${runId}:${source.id}`;
  await database.batch([
    database.prepare(`INSERT INTO canonical_source_snapshots (
      id, run_id, source_id, provider, captured_at, parser_version, status,
      existing_open_count, observed_open_count, missing_count, missing_ratio_bps,
      fingerprint, quarantine_reason, board_id
    ) VALUES (?, ?, ?, ?, ?, ?, 'quarantined', ?, 0, ?, ?, ?, ?, ?)`).bind(
      snapshotId,
      runId,
      source.id,
      source.provider,
      now,
      parserVersionFor(source.provider),
      existingOpenCount,
      existingOpenCount,
      existingOpenCount ? 10_000 : 0,
      snapshotFingerprint([]),
      quarantineReason,
      source.boardId
    ),
    database.prepare(`UPDATE company_sources SET last_attempted_at=?, last_error=?,
      consecutive_failures=consecutive_failures+1,
      discovery_status='quarantined', quarantine_snapshot_id=?,
      quarantine_application_id=NULL WHERE id=?
      AND (last_attempted_at IS NULL OR last_attempted_at <= ?)`)
      .bind(now, message, snapshotId, source.id, now),
  ]);
  return {
    sourceId: source.id,
    companyId: source.companyId,
    provider: source.provider,
    status: "quarantined",
    snapshotId,
    observed: 0,
    verified: 0,
    opened: 0,
    closed: 0,
    error: message,
    quarantineReason,
  };
}
