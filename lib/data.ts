import { POSTING_KIND_VERSION, postingKind } from "./posting-kind";
import { LINKEDIN_ID_ANCHORS, linkedInListedBy, matchLinkedInCard, type LinkedInAnchor, type LinkedInCard } from "./linkedin-dates";
import { retryWhenOverloaded } from "./d1-retry";
import { listingDates } from "./listing-dates";
import { env } from "cloudflare:workers";
import { realDatabase } from "./watched-db";
import { jobMarket, matchesCountryFilter, type CountryFilter } from "./job-normalization";
import { companyDiscoveryStatuses, deriveDiscoveryStatus } from "./pipeline-status";
import { companyDiverseJobs } from "./derive";
import { jobSummary, skillsNamed } from "./job-facts";
import { DISCOVERY_PIPELINE_VERSION } from "./discovery-version";
import { discoveryPermissionSql, discoveryRunnableSql } from "./discovery-policy";
import {
  buildStartupDomainPilot,
  careerFingerprint,
  registryIdentityConflicts,
  registrableDomain,
  type StartupDomainEntry,
  type StartupDomainEvidenceInput,
} from "./domain-registry";
import { companyScoreReceipts } from "./hiring-score";
import type { FundingCompanyLead, FundingDiscovery } from "./funding-discovery";
import { fundingLeadEvidenceInput } from "./funding-discovery";
import { persistFundingDiscoveryRecords } from "./funding-store";
import type { HiringSignalImport } from "./hiring-signals";
import { prepareSeedJobStatement } from "./job-store";
import { findPlaces } from "./places";
import { homeCopy } from "./home/home-copy";
import { buildJobSearchSql, JOB_WORDS_SQL, JOBS_BY_ID_INDEX, JOBS_BY_ID_INDEX_NAME, JOBS_SEARCH_INDEX, JOBS_SEARCH_INDEX_NAME, JobSearchError, resolveExcludedCompanies, type JobSearchInput } from "./job-search";
import { seedChanges, seedCompanies, seedJobs } from "./seed";
import {
  listActiveHiringSignalRecords,
  listOffBoardVerifiedOpeningRecords,
  persistHiringSignalRecords,
} from "./signal-store";
import { promoteHiringSignal } from "./signal-promotion";
import { isBoardTracked } from "./tracked-boards";
import { COMPANY_FIELDS_SCHEMA, sectorOrChoice } from "./company-fields";
import { COMPANY_SOURCE_SEEDS, INVESTOR_SOURCE_SEEDS, sourceKey } from "./source-registry";
import {
  type ChangeEvent,
  type HomepageChangeEvent,
  type Company,
  type CoverageMetrics,
  type DashboardJob,
  type HiringSignal,
  type Job,
} from "./types";

let initialization: Promise<void> | null = null;

const companyColumns = `
  id, slug, name, domain, description, founded_year as foundedYear,
  headquarters, employee_range as employeeRange, industry, sector, stage,
  funding_mode as fundingMode, lifecycle_status as lifecycleStatus,
  hiring_score as hiringScore, evidence_confidence as evidenceConfidence,
  latest_funding_label as latestFundingLabel, latest_funding_date as latestFundingDate,
  careers_url as careersUrl, source_url as sourceUrl,
  open_job_count as openJobCount, last_verified_at as lastVerifiedAt
`;

const jobColumns = `
  jobs.id, jobs.company_id as companyId, jobs.external_id as externalId, jobs.provider,
  jobs.source_id as sourceId, jobs.title, jobs.role_family as roleFamily,
  jobs.location, jobs.remote_status as remoteStatus,
  jobs.employment_type as employmentType, jobs.compensation,
  jobs.canonical_url as canonicalUrl, jobs.source, jobs.status,
  jobs.first_seen_at as firstSeenAt, jobs.last_seen_at as lastSeenAt,
  jobs.source_updated_at as sourceUpdatedAt, jobs.published_at as publishedAt,
  jobs.last_verified_at as lastVerifiedAt, jobs.closed_at as closedAt,
  jobs.raw_url as rawUrl, jobs.discovery_channel as discoveryChannel,
  jobs.evidence_url as evidenceUrl, jobs.parser_version as parserVersion,
  jobs.snapshot_run_id as snapshotRunId,
  jobs.linkedin_presence_state as linkedInPresenceState,
  jobs.linkedin_evidence_url as linkedInEvidenceUrl,
  jobs.linkedin_checked_at as linkedInCheckedAt, jobs.description, jobs.summary,
  CASE WHEN jobs.requirements_version = 0 THEN 'not_checked'
    ELSE COALESCE(jobs.visa_sponsorship, 'not_stated') END as visaSponsorship,
  CASE WHEN jobs.requirements_version = 0 THEN 'not_checked'
    ELSE COALESCE(jobs.work_eligibility, 'not_stated') END as workEligibility,
  jobs.min_years as minYearsExperience,
  jobs.posting_kind as postingKind
`;

/** Just what hiring scores read: no descriptions, so full-table reads stay small. */
const scoreJobColumns = `jobs.id, jobs.company_id as companyId, jobs.status, jobs.last_verified_at as lastVerifiedAt`;
const scoreChangeColumns = `id, entity_type as entityType, entity_id as entityId, change_type as changeType, occurred_at as occurredAt`;

const changeColumns = `
  id, entity_type as entityType, entity_id as entityId, change_type as changeType,
  title, description, occurred_at as occurredAt, source_url as sourceUrl
`;

const dashboardJobColumns = `
  id, company_id as companyId, provider, title, role_family as roleFamily,
  location, remote_status as remoteStatus, employment_type as employmentType,
  compensation, canonical_url as canonicalUrl, source, status,
  first_seen_at as firstSeenAt, last_verified_at as lastVerifiedAt,
  closed_at as closedAt, summary
`;

async function batchInChunks(statements: D1PreparedStatement[], size = 50) {
  for (let index = 0; index < statements.length; index += size) {
    await env.DB.batch(statements.slice(index, index + size));
  }
}

/**
 * Reconcile the stored sector from the source industry and company context.
 *
 * Portfolio discovery cannot publish an industry label. Older discovered rows
 * used `Other` for that absence, so normalize only those clearly marked
 * discovery profiles to `Not published`; an explicitly sourced `Other` label
 * remains untouched. The sector update is idempotent and does not need a
 * schema migration.
 */
async function backfillCompanySectors() {
  await env.DB.prepare(COMPANY_FIELDS_SCHEMA).run();
  const companies = await env.DB.prepare(`SELECT id, name, domain, description, industry, companies.sector,
    company_fields.sector AS choice FROM companies LEFT JOIN company_fields ON company_fields.company_id = companies.id`).all<{
    id: string;
    name: string;
    domain: string;
    description: string;
    industry: string;
    sector: string;
    choice: string | null;
  }>();
  const statements = companies.results.flatMap((company) => {
    const discoveredPlaceholder =
      /^(?:other)$/i.test(company.industry.trim()) &&
      company.description.trim().toLowerCase().startsWith(
        "profile discovered from an official investor portfolio"
      );
    const industry = discoveredPlaceholder ? "Not published" : company.industry;
    const normalized = sectorOrChoice(industry, company, company.choice);
    return company.industry === industry && company.sector === normalized
      ? []
      : [env.DB.prepare("UPDATE companies SET industry=?, sector=? WHERE id=?")
          .bind(industry, normalized, company.id)];
  });
  if (statements.length) await batchInChunks(statements);
  return statements.length;
}

async function initializeDatabase() {
  if (!env.DB) throw new Error("D1 binding DB is unavailable.");

  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      domain TEXT NOT NULL,
      description TEXT NOT NULL,
      founded_year INTEGER,
      headquarters TEXT NOT NULL,
      employee_range TEXT NOT NULL,
      industry TEXT NOT NULL,
      sector TEXT NOT NULL,
      stage TEXT NOT NULL,
      funding_mode TEXT NOT NULL,
      lifecycle_status TEXT NOT NULL,
      hiring_score INTEGER NOT NULL,
      evidence_confidence INTEGER NOT NULL,
      latest_funding_label TEXT NOT NULL,
      latest_funding_date TEXT,
      careers_url TEXT NOT NULL,
      source_url TEXT NOT NULL,
      open_job_count INTEGER NOT NULL,
      last_verified_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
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
      last_seen_at TEXT NOT NULL DEFAULT '',
      source_updated_at TEXT,
      last_verified_at TEXT NOT NULL,
      closed_at TEXT,
      raw_url TEXT NOT NULL DEFAULT '',
      discovery_channel TEXT NOT NULL DEFAULT 'public_ats',
      evidence_url TEXT NOT NULL DEFAULT '',
      parser_version TEXT NOT NULL DEFAULT 'legacy',
      snapshot_run_id TEXT NOT NULL DEFAULT 'legacy',
      linkedin_presence_state TEXT NOT NULL DEFAULT 'unknown' CHECK(
        linkedin_presence_state IN ('confirmed','not_observed','unknown')
      ),
      linkedin_evidence_url TEXT,
      linkedin_checked_at TEXT,
      description TEXT,
      summary TEXT NOT NULL,
      CHECK(linkedin_presence_state='unknown' OR (
        linkedin_evidence_url IS NOT NULL AND linkedin_checked_at IS NOT NULL
      ))
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS job_observations (
      id TEXT PRIMARY KEY NOT NULL,
      job_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      source_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      normalized_canonical_url TEXT NOT NULL,
      title TEXT NOT NULL,
      location TEXT NOT NULL,
      employment_type TEXT NOT NULL,
      description TEXT,
      summary TEXT NOT NULL,
      published_at TEXT,
      status TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      last_verified_at TEXT NOT NULL,
      closed_at TEXT,
      raw_url TEXT NOT NULL,
      evidence_url TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      snapshot_run_id TEXT NOT NULL,
      match_method TEXT NOT NULL CHECK(match_method IN (
        'new','stable_id','canonical_url','high_confidence','backfill'
      )),
      match_score_bps INTEGER NOT NULL CHECK(match_score_bps BETWEEN 0 AND 10000),
      UNIQUE(provider, source_id, external_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hiring_signals (
      id TEXT PRIMARY KEY,
      company_id TEXT,
      company_name TEXT NOT NULL,
      company_domain TEXT NOT NULL,
      role_function TEXT NOT NULL,
      summary TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK(source_kind IN (
        'company_blog','rss','github','hacker_news','authorized_api','submission'
      )),
      source_url TEXT NOT NULL,
      evidence_url TEXT NOT NULL,
      source_rights_url TEXT NOT NULL,
      application_url TEXT,
      permission_status TEXT NOT NULL CHECK(permission_status IN (
        'permitted','authorized','manual_reviewed'
      )),
      confidence INTEGER NOT NULL CHECK(confidence BETWEEN 0 AND 100),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN (
        'active','expired','unverifiable','promoted'
      )),
      observed_at TEXT NOT NULL,
      last_verified_at TEXT NOT NULL,
      expires_at TEXT NOT NULL CHECK(expires_at > observed_at),
      promoted_job_id TEXT,
      CHECK(
        (status='promoted' AND promoted_job_id IS NOT NULL) OR
        (status<>'promoted' AND promoted_job_id IS NULL)
      )
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hiring_signal_promotions (
      signal_id TEXT PRIMARY KEY NOT NULL,
      job_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      source_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      evidence_url TEXT NOT NULL,
      source_rights_url TEXT NOT NULL,
      discovery_source_kind TEXT NOT NULL,
      verified_at TEXT NOT NULL,
      run_id TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS changes (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      change_type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      source_url TEXT NOT NULL
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS jobs_company_idx ON jobs(company_id, status)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS changes_occurred_idx ON changes(occurred_at DESC)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS investor_sources (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, portfolio_url TEXT NOT NULL,
      jobs_url TEXT, terms_url TEXT, access_mode TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      mandatory INTEGER NOT NULL DEFAULT 0, review_notes TEXT NOT NULL DEFAULT '',
      last_attempted_at TEXT, last_successful_at TEXT, last_error TEXT,
      discovery_cursor INTEGER NOT NULL DEFAULT 0
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS company_sources (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, provider TEXT NOT NULL, board_id TEXT NOT NULL,
      careers_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      discovery_status TEXT NOT NULL DEFAULT 'active', first_discovered_at TEXT NOT NULL,
      last_attempted_at TEXT, last_successful_at TEXT, last_error TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0, review_notes TEXT NOT NULL DEFAULT '',
      quarantine_snapshot_id TEXT, quarantine_application_id TEXT,
      UNIQUE(provider, board_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS company_investors (
      company_id TEXT NOT NULL, investor_source_id TEXT NOT NULL, first_discovered_at TEXT NOT NULL,
      evidence_url TEXT NOT NULL, PRIMARY KEY(company_id, investor_source_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS discovery_queue (
      id TEXT PRIMARY KEY, normalized_domain TEXT NOT NULL UNIQUE, company_name TEXT NOT NULL,
      website_url TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN (
        'discovered','resolving','canonical_source_found','active',
        'needs_review','unsupported','rejected'
      )), first_discovered_at TEXT NOT NULL,
      last_attempted_at TEXT, discovery_version TEXT, last_outcome TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT,
      review_notes TEXT NOT NULL DEFAULT ''
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS discovery_queue_investors (
      candidate_id TEXT NOT NULL, investor_source_id TEXT NOT NULL, evidence_url TEXT NOT NULL,
      first_discovered_at TEXT NOT NULL, PRIMARY KEY(candidate_id, investor_source_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS discovery_review_batches (
      id TEXT PRIMARY KEY, requested_count INTEGER NOT NULL,
      assigned_count INTEGER NOT NULL DEFAULT 0,
      processed_count INTEGER NOT NULL DEFAULT 0,
      ready_count INTEGER NOT NULL DEFAULT 0,
      needs_review_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN (
        'queued','processing','ready','completed','failed'
      )), created_at TEXT NOT NULL, completed_at TEXT
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS discovery_candidate_reviews (
      batch_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN (
        'queued','processing','ready','needs_review','failed','approved','rejected','activated'
      )), company_name TEXT NOT NULL, normalized_domain TEXT NOT NULL,
      website_url TEXT NOT NULL, provider TEXT, board_id TEXT, careers_url TEXT,
      job_count INTEGER NOT NULL DEFAULT 0, jobs_json TEXT NOT NULL DEFAULT '[]',
      fingerprint TEXT, observed_at TEXT, last_attempted_at TEXT, last_error TEXT,
      reviewed_at TEXT, review_reason TEXT,
      PRIMARY KEY(batch_id, candidate_id)
    )`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS discovery_candidate_reviews_batch_status_idx
      ON discovery_candidate_reviews(batch_id, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS discovery_candidate_reviews_candidate_status_idx
      ON discovery_candidate_reviews(candidate_id, status)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS startup_domains (
      canonical_domain TEXT PRIMARY KEY, company_id TEXT UNIQUE,
      company_name TEXT NOT NULL, website_url TEXT NOT NULL,
      activity_state TEXT NOT NULL DEFAULT 'unknown' CHECK(activity_state IN (
        'unknown','active','inactive'
      )),
      review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN (
        'pending','verified','rejected'
      )),
      pilot_cohort TEXT, careers_url TEXT, ats_provider TEXT, ats_board_id TEXT,
      career_fingerprint TEXT, last_discovery_attempt_at TEXT,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS startup_domain_aliases (
      alias_domain TEXT PRIMARY KEY, canonical_domain TEXT NOT NULL,
      relation TEXT NOT NULL DEFAULT 'alias' CHECK(relation='alias'),
      evidence_url TEXT NOT NULL, permission_status TEXT NOT NULL,
      source_terms_url TEXT, observed_at TEXT NOT NULL,
      CHECK(alias_domain <> canonical_domain)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS startup_domain_acquisitions (
      canonical_domain TEXT NOT NULL, related_domain TEXT NOT NULL,
      relation TEXT NOT NULL CHECK(relation IN ('acquired_from','acquired_by')),
      evidence_url TEXT NOT NULL, permission_status TEXT NOT NULL,
      source_terms_url TEXT, observed_at TEXT NOT NULL,
      PRIMARY KEY(canonical_domain, related_domain, relation, evidence_url),
      CHECK(canonical_domain <> related_domain)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS startup_domain_evidence (
      canonical_domain TEXT NOT NULL, source_kind TEXT NOT NULL, source_id TEXT NOT NULL,
      source_classification TEXT NOT NULL, evidence_url TEXT NOT NULL,
      permission_status TEXT NOT NULL, source_terms_url TEXT, observed_at TEXT NOT NULL,
      observed_website_urls_json TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY(canonical_domain, source_kind, source_id, evidence_url)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS startup_domain_imports (
      cohort TEXT PRIMARY KEY, expected_domains INTEGER NOT NULL,
      persisted_domains INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('running','completed','failed')),
      started_at TEXT NOT NULL, completed_at TEXT, error_message TEXT
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS startup_domain_cohorts (
      canonical_domain TEXT NOT NULL, cohort TEXT NOT NULL, included_at TEXT NOT NULL,
      PRIMARY KEY(canonical_domain, cohort)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS ingestion_runs (
      id TEXT PRIMARY KEY, started_at TEXT NOT NULL, completed_at TEXT,
      status TEXT NOT NULL, metrics_json TEXT NOT NULL DEFAULT '{}'
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS refresh_runs (
      run_key TEXT PRIMARY KEY, requested_at TEXT NOT NULL, completed_at TEXT,
      status TEXT NOT NULL, http_status INTEGER, response_json TEXT
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS ingestion_source_results (
      run_id TEXT NOT NULL, source_kind TEXT NOT NULL, source_id TEXT NOT NULL,
      status TEXT NOT NULL, attempted_at TEXT NOT NULL, completed_at TEXT,
      discovered_count INTEGER NOT NULL DEFAULT 0, verified_count INTEGER NOT NULL DEFAULT 0,
      opened_count INTEGER NOT NULL DEFAULT 0, closed_count INTEGER NOT NULL DEFAULT 0,
      error_code TEXT, error_message TEXT,
      PRIMARY KEY(run_id, source_kind, source_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS canonical_source_snapshots (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, source_id TEXT NOT NULL,
      provider TEXT NOT NULL, captured_at TEXT NOT NULL, parser_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('accepted','quarantined')),
      existing_open_count INTEGER NOT NULL, observed_open_count INTEGER NOT NULL,
      missing_count INTEGER NOT NULL, missing_ratio_bps INTEGER NOT NULL,
      fingerprint TEXT NOT NULL, quarantine_reason TEXT, board_id TEXT,
      UNIQUE(run_id, source_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS canonical_snapshot_members (
      snapshot_id TEXT NOT NULL, external_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('observed','missing','existing')),
      PRIMARY KEY(snapshot_id, external_id, kind)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS canonical_snapshot_applications (
      idempotency_key TEXT PRIMARY KEY, snapshot_id TEXT NOT NULL UNIQUE,
      source_id TEXT NOT NULL, provider TEXT NOT NULL, board_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN (
        'running','applied','rejected','failed','uncertain'
      )),
      reason TEXT NOT NULL, original_fingerprint TEXT NOT NULL,
      fresh_fingerprint TEXT, original_existing_count INTEGER NOT NULL,
      fresh_existing_count INTEGER, original_observed_count INTEGER NOT NULL,
      fresh_observed_count INTEGER, original_missing_count INTEGER NOT NULL,
      fresh_missing_count INTEGER, requested_at TEXT NOT NULL, completed_at TEXT,
      opened_count INTEGER NOT NULL DEFAULT 0,
      closed_count INTEGER NOT NULL DEFAULT 0, error TEXT
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS fragile_job_misses (
      job_id TEXT NOT NULL, source_id TEXT NOT NULL,
      first_miss_at TEXT NOT NULL, last_miss_at TEXT NOT NULL,
      clean_miss_count INTEGER NOT NULL CHECK(clean_miss_count >= 1),
      last_run_id TEXT NOT NULL,
      PRIMARY KEY (job_id, source_id)
    )`),
  ]);

  // D1 databases created before normalized sectors existed need a safe,
  // forward-only additive migration before any company SELECT runs.
  const companyInfo = await env.DB.prepare("PRAGMA table_info(companies)")
    .all<{ name: string }>();
  if (!companyInfo.results.some((column) => column.name === "sector")) {
    await env.DB.prepare(
      "ALTER TABLE companies ADD COLUMN sector TEXT NOT NULL DEFAULT 'Other'"
    ).run();
  }
  const sourceInfo = await env.DB.prepare("PRAGMA table_info(company_sources)")
    .all<{ name: string }>();
  if (!sourceInfo.results.some((column) => column.name === "quarantine_snapshot_id")) {
    await env.DB.prepare(
      "ALTER TABLE company_sources ADD COLUMN quarantine_snapshot_id TEXT"
    ).run();
  }
  if (!sourceInfo.results.some((column) => column.name === "quarantine_application_id")) {
    await env.DB.prepare(
      "ALTER TABLE company_sources ADD COLUMN quarantine_application_id TEXT"
    ).run();
  }
  const snapshotInfo = await env.DB.prepare("PRAGMA table_info(canonical_source_snapshots)")
    .all<{ name: string }>();
  if (!snapshotInfo.results.some((column) => column.name === "board_id")) {
    await env.DB.prepare(
      "ALTER TABLE canonical_source_snapshots ADD COLUMN board_id TEXT"
    ).run();
  }
  const discoveryQueueInfo = await env.DB.prepare("PRAGMA table_info(discovery_queue)")
    .all<{ name: string }>();
  if (!discoveryQueueInfo.results.some((column) => column.name === "discovery_version")) {
    await env.DB.prepare(
      "ALTER TABLE discovery_queue ADD COLUMN discovery_version TEXT"
    ).run();
  }
  if (!discoveryQueueInfo.results.some((column) => column.name === "last_outcome")) {
    await env.DB.prepare(
      "ALTER TABLE discovery_queue ADD COLUMN last_outcome TEXT"
    ).run();
  }
  if (!discoveryQueueInfo.results.some((column) => column.name === "attempt_count")) {
    await env.DB.prepare(
      "ALTER TABLE discovery_queue ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0"
    ).run();
  }
  if (!discoveryQueueInfo.results.some((column) => column.name === "next_attempt_at")) {
    await env.DB.prepare(
      "ALTER TABLE discovery_queue ADD COLUMN next_attempt_at TEXT"
    ).run();
  }
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS discovery_queue_retry_idx
    ON discovery_queue(status, next_attempt_at, first_discovered_at)`).run();
  const jobInfo = await env.DB.prepare("PRAGMA table_info(jobs)").all<{ name: string }>();
  const jobColumnNames = new Set(jobInfo.results.map((column) => column.name));
  if (!jobColumnNames.has("provider")) {
    await env.DB.prepare("ALTER TABLE jobs ADD COLUMN provider TEXT NOT NULL DEFAULT 'ashby'").run();
  }
  if (!jobColumnNames.has("source_id")) {
    await env.DB.prepare("ALTER TABLE jobs ADD COLUMN source_id TEXT NOT NULL DEFAULT 'legacy'").run();
  }
  if (!jobColumnNames.has("published_at")) {
    await env.DB.prepare("ALTER TABLE jobs ADD COLUMN published_at TEXT").run();
  }
  const jobProvenanceColumns = [
    ["last_seen_at", "ALTER TABLE jobs ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT ''"],
    ["source_updated_at", "ALTER TABLE jobs ADD COLUMN source_updated_at TEXT"],
    ["raw_url", "ALTER TABLE jobs ADD COLUMN raw_url TEXT NOT NULL DEFAULT ''"],
    [
      "discovery_channel",
      "ALTER TABLE jobs ADD COLUMN discovery_channel TEXT NOT NULL DEFAULT 'public_ats'",
    ],
    ["evidence_url", "ALTER TABLE jobs ADD COLUMN evidence_url TEXT NOT NULL DEFAULT ''"],
    [
      "parser_version",
      "ALTER TABLE jobs ADD COLUMN parser_version TEXT NOT NULL DEFAULT 'legacy'",
    ],
    [
      "snapshot_run_id",
      "ALTER TABLE jobs ADD COLUMN snapshot_run_id TEXT NOT NULL DEFAULT 'legacy'",
    ],
    ["linkedin_evidence_url", "ALTER TABLE jobs ADD COLUMN linkedin_evidence_url TEXT"],
    ["linkedin_checked_at", "ALTER TABLE jobs ADD COLUMN linkedin_checked_at TEXT"],
    ["description", "ALTER TABLE jobs ADD COLUMN description TEXT"],
    ["visa_sponsorship", "ALTER TABLE jobs ADD COLUMN visa_sponsorship TEXT"],
    ["work_eligibility", "ALTER TABLE jobs ADD COLUMN work_eligibility TEXT"],
    ["min_years", "ALTER TABLE jobs ADD COLUMN min_years REAL"],
    [
      "requirements_version",
      "ALTER TABLE jobs ADD COLUMN requirements_version INTEGER NOT NULL DEFAULT 0",
    ],
    ["posting_kind", "ALTER TABLE jobs ADD COLUMN posting_kind TEXT NOT NULL DEFAULT 'role'"],
    [
      "posting_kind_version",
      "ALTER TABLE jobs ADD COLUMN posting_kind_version INTEGER NOT NULL DEFAULT 0",
    ],
    [
      "linkedin_presence_state",
      `ALTER TABLE jobs ADD COLUMN linkedin_presence_state TEXT NOT NULL DEFAULT 'unknown'
        CHECK(linkedin_presence_state IN ('confirmed','not_observed','unknown') AND
          (linkedin_presence_state='unknown' OR
            (linkedin_evidence_url IS NOT NULL AND linkedin_checked_at IS NOT NULL)))`,
    ],
  ] as const;
  for (const [column, statement] of jobProvenanceColumns) {
    if (!jobColumnNames.has(column)) await env.DB.prepare(statement).run();
  }
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS job_vectors (job_id TEXT PRIMARY KEY NOT NULL, source_key TEXT NOT NULL, vector TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_free_usage (day TEXT PRIMARY KEY NOT NULL, neurons REAL NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS old_job_links (old_id TEXT PRIMARY KEY NOT NULL, provider TEXT NOT NULL, source_id TEXT NOT NULL, external_id TEXT NOT NULL, title TEXT NOT NULL, company_name TEXT NOT NULL, company_domain TEXT NOT NULL, url TEXT NOT NULL)"),
  ]);
  const observationInfo = await env.DB.prepare("PRAGMA table_info(job_observations)")
    .all<{ name: string }>();
  if (!observationInfo.results.some((column) => column.name === "description")) {
    await env.DB.prepare(
      "ALTER TABLE job_observations ADD COLUMN description TEXT"
    ).run();
  }
  await env.DB.prepare(`UPDATE jobs SET
    last_seen_at=CASE WHEN last_seen_at='' THEN last_verified_at ELSE last_seen_at END,
    raw_url=CASE WHEN raw_url='' THEN canonical_url ELSE raw_url END,
    evidence_url=CASE WHEN evidence_url='' THEN canonical_url ELSE evidence_url END
    WHERE last_seen_at='' OR raw_url='' OR evidence_url=''`).run();
  const investorInfo = await env.DB.prepare("PRAGMA table_info(investor_sources)")
    .all<{ name: string }>();
  if (!investorInfo.results.some((column) => column.name === "discovery_cursor")) {
    await env.DB.prepare(
      "ALTER TABLE investor_sources ADD COLUMN discovery_cursor INTEGER NOT NULL DEFAULT 0"
    ).run();
  }
  if (!investorInfo.results.some((column) => column.name === "terms_url")) {
    await env.DB.prepare(
      "ALTER TABLE investor_sources ADD COLUMN terms_url TEXT"
    ).run();
  }
  const aliasInfo = await env.DB.prepare("PRAGMA table_info(startup_domain_aliases)")
    .all<{ name: string }>();
  if (!aliasInfo.results.some((column) => column.name === "source_terms_url")) {
    await env.DB.prepare(
      "ALTER TABLE startup_domain_aliases ADD COLUMN source_terms_url TEXT"
    ).run();
  }
  const registryEvidenceInfo = await env.DB.prepare(
    "PRAGMA table_info(startup_domain_evidence)"
  ).all<{ name: string }>();
  if (
    !registryEvidenceInfo.results.some(
      (column) => column.name === "observed_website_urls_json"
    )
  ) {
    await env.DB.prepare(
      "ALTER TABLE startup_domain_evidence ADD COLUMN observed_website_urls_json TEXT NOT NULL DEFAULT '[]'"
    ).run();
  }
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS jobs_source_status_idx ON jobs(provider, source_id, status)"
  ).run();
  await env.DB.batch([
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS job_observations_job_status_idx
      ON job_observations(job_id, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS job_observations_company_url_idx
      ON job_observations(company_id, normalized_canonical_url)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS job_observations_source_status_idx
      ON job_observations(provider, source_id, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS startup_domains_pilot_idx
      ON startup_domains(pilot_cohort, review_status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS startup_domain_aliases_canonical_idx
      ON startup_domain_aliases(canonical_domain)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS startup_domain_acquisitions_related_idx
      ON startup_domain_acquisitions(related_domain)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS startup_domain_evidence_source_idx
      ON startup_domain_evidence(source_kind, source_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS startup_domain_cohorts_cohort_idx
      ON startup_domain_cohorts(cohort)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS canonical_source_snapshots_source_idx
      ON canonical_source_snapshots(source_id, captured_at)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS canonical_snapshot_members_snapshot_idx
      ON canonical_snapshot_members(snapshot_id, kind)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS canonical_snapshot_applications_source_idx
      ON canonical_snapshot_applications(source_id, requested_at)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS fragile_job_misses_source_idx
      ON fragile_job_misses(source_id, first_miss_at)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS hiring_signals_active_idx
      ON hiring_signals(status, expires_at)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS hiring_signals_company_idx
      ON hiring_signals(company_domain, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS hiring_signal_promotions_job_idx
      ON hiring_signal_promotions(job_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS hiring_signal_promotions_company_idx
      ON hiring_signal_promotions(company_id, verified_at)`),
  ]);
  await backfillCompanySectors();

  const existing = await env.DB.prepare("SELECT COUNT(*) as count FROM companies").first<{ count: number }>();
  const hadCompanies = Number(existing?.count || 0) > 0;

  const profileStatements = seedCompanies.map((company) =>
    env.DB.prepare(`INSERT INTO companies (
      id, slug, name, domain, description, founded_year, headquarters, employee_range,
      industry, sector, stage, funding_mode, lifecycle_status, hiring_score, evidence_confidence,
      latest_funding_label, latest_funding_date, careers_url, source_url, open_job_count,
      last_verified_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      slug=excluded.slug, name=excluded.name, domain=excluded.domain,
      description=excluded.description, founded_year=excluded.founded_year,
      headquarters=excluded.headquarters, employee_range=excluded.employee_range,
      industry=excluded.industry, sector=excluded.sector,
      stage=CASE
        WHEN companies.latest_funding_date IS NULL OR
          (excluded.latest_funding_date IS NOT NULL AND excluded.latest_funding_date > companies.latest_funding_date)
        THEN excluded.stage ELSE companies.stage END,
      funding_mode=excluded.funding_mode, lifecycle_status=excluded.lifecycle_status,
      latest_funding_label=CASE
        WHEN companies.latest_funding_date IS NULL OR
          (excluded.latest_funding_date IS NOT NULL AND excluded.latest_funding_date > companies.latest_funding_date)
        THEN excluded.latest_funding_label ELSE companies.latest_funding_label END,
      latest_funding_date=CASE
        WHEN companies.latest_funding_date IS NULL OR
          (excluded.latest_funding_date IS NOT NULL AND excluded.latest_funding_date > companies.latest_funding_date)
        THEN excluded.latest_funding_date ELSE companies.latest_funding_date END,
      careers_url=excluded.careers_url, source_url=excluded.source_url`).bind(
      company.id, company.slug, company.name, company.domain, company.description,
      company.foundedYear, company.headquarters, company.employeeRange, company.industry,
      company.sector, company.stage, company.fundingMode, company.lifecycleStatus,
      company.hiringScore, company.evidenceConfidence, company.latestFundingLabel,
      company.latestFundingDate, company.careersUrl, company.sourceUrl,
      company.openJobCount, company.lastVerifiedAt
    )
  );

  // Profiles are always upserted so a deployment expands an existing D1
  // without resetting live counts, scores, or verification timestamps.
  await env.DB.batch(profileStatements);
  const discoveredAt = new Date().toISOString();
  await env.DB.batch([
    ...INVESTOR_SOURCE_SEEDS.map((source) => env.DB.prepare(`INSERT INTO investor_sources (
      id, name, kind, portfolio_url, jobs_url, terms_url, access_mode,
      enabled, mandatory, review_notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind,
      portfolio_url=excluded.portfolio_url, jobs_url=excluded.jobs_url,
      terms_url=excluded.terms_url,
      access_mode=excluded.access_mode, enabled=excluded.enabled,
      mandatory=excluded.mandatory, review_notes=excluded.review_notes`).bind(
      source.id, source.name, source.kind, source.portfolioUrl, source.jobsUrl,
      source.termsUrl || null, source.access, source.enabled ? 1 : 0,
      source.mandatory ? 1 : 0, source.reviewNotes
    )),
    ...COMPANY_SOURCE_SEEDS.map((source) => env.DB.prepare(`INSERT OR IGNORE INTO company_sources (
      id, company_id, provider, board_id, careers_url, enabled, discovery_status,
      first_discovered_at, consecutive_failures, review_notes
    ) VALUES (?, ?, ?, ?, ?, 1, 'active', ?, 0, 'Typed bootstrap source')`).bind(
      sourceKey(source.provider, source.boardId), source.companyId, source.provider,
      source.boardId, source.careersUrl, discoveredAt
    )),
  ]);
  const registryCompanies = await env.DB.prepare(`SELECT
    c.id, c.name, c.domain, c.careers_url as careersUrl, c.source_url as sourceUrl,
    s.provider, s.board_id as boardId
    FROM companies c LEFT JOIN company_sources s ON s.id=(
      SELECT selected.id FROM company_sources selected
      WHERE selected.company_id=c.id ORDER BY selected.enabled DESC, selected.id LIMIT 1
    ) ORDER BY c.id`).all<{
      id: string;
      name: string;
      domain: string;
      careersUrl: string;
      sourceUrl: string;
      provider: string | null;
      boardId: string | null;
    }>();
  const registryObservedAt = new Date().toISOString();
  const registryBackfill: D1PreparedStatement[] = [];
  for (const company of registryCompanies.results) {
    const canonicalDomain = registrableDomain(company.domain);
    if (!canonicalDomain) continue;
    const fingerprint = company.provider && company.boardId
      ? careerFingerprint(company.provider, company.boardId, company.careersUrl)
      : null;
    registryBackfill.push(
      env.DB.prepare(`INSERT INTO startup_domains (
        canonical_domain, company_id, company_name, website_url, activity_state,
        review_status, pilot_cohort, careers_url, ats_provider, ats_board_id,
        career_fingerprint, first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, 'active', 'verified', 'production-baseline', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_domain) DO UPDATE SET
        company_id=COALESCE(startup_domains.company_id, excluded.company_id),
        company_name=excluded.company_name, activity_state='active',
        review_status='verified', careers_url=excluded.careers_url,
        ats_provider=excluded.ats_provider, ats_board_id=excluded.ats_board_id,
        career_fingerprint=excluded.career_fingerprint, last_seen_at=excluded.last_seen_at`)
        .bind(
          canonicalDomain,
          company.id,
          company.name,
          `https://${canonicalDomain}/`,
          company.careersUrl,
          company.provider,
          company.boardId,
          fingerprint,
          registryObservedAt,
          registryObservedAt
        ),
      env.DB.prepare(`INSERT OR IGNORE INTO startup_domain_evidence (
        canonical_domain, source_kind, source_id, source_classification,
        evidence_url, permission_status, source_terms_url, observed_at
      ) VALUES (?, 'production_baseline', ?, 'canonically_verified_company',
        ?, 'manual_only', NULL, ?)`)
        .bind(canonicalDomain, company.id, company.sourceUrl, registryObservedAt)
    );
  }
  await batchInChunks(registryBackfill);
  if (!hadCompanies) {
    const jobStatements = seedJobs.map((job) => {
      const canonicalSource = COMPANY_SOURCE_SEEDS.find(
        (source) => source.companyId === job.companyId
      );
      if (!canonicalSource) {
        throw new Error(`Seed job ${job.id} has no canonical company source.`);
      }
      return prepareSeedJobStatement(
        env.DB,
        job,
        canonicalSource.provider,
        sourceKey(canonicalSource.provider, canonicalSource.boardId)
      );
    });

    const changeStatements = seedChanges.map((change) =>
      env.DB.prepare(`INSERT OR IGNORE INTO changes (
      id, entity_type, entity_id, change_type, title, description, occurred_at, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      change.id, change.entityType, change.entityId, change.changeType,
      change.title, change.description, change.occurredAt, change.sourceUrl
    )
    );

    // Company rows already exist from the profile upsert above.
    await env.DB.batch([...jobStatements, ...changeStatements]);
  }
  // Backfill before enforcing source identity. This preserves existing rows
  // while avoiding collisions between identical external ids on different boards.
  await env.DB.prepare(`UPDATE jobs SET
    provider=COALESCE((SELECT provider FROM company_sources s
      WHERE s.company_id=jobs.company_id ORDER BY s.id LIMIT 1), provider),
    source_id=COALESCE((SELECT id FROM company_sources s
      WHERE s.company_id=jobs.company_id ORDER BY s.id LIMIT 1), source_id)
    WHERE source_id='legacy'`).run();
  // Every canonical row has at least one source observation on the same
  // initialization pass, including newly inserted seed rows.
  await env.DB.prepare(`INSERT OR IGNORE INTO job_observations (
    id, job_id, company_id, provider, source_id, external_id, canonical_url,
    normalized_canonical_url, title, location, employment_type, description, summary,
    published_at, status, first_seen_at, last_seen_at, last_verified_at,
    closed_at, raw_url, evidence_url, parser_version, snapshot_run_id,
    match_method, match_score_bps
  ) SELECT 'observation_' || id, id, company_id, provider, source_id, external_id,
    canonical_url, canonical_url, title, location, employment_type, description, summary,
    published_at, status, first_seen_at, last_seen_at, last_verified_at,
    closed_at, raw_url, evidence_url, parser_version, snapshot_run_id,
    'backfill', 10000 FROM jobs`).run();
  await env.DB.prepare(
    "CREATE UNIQUE INDEX IF NOT EXISTS jobs_provider_identity_idx ON jobs(provider, source_id, external_id)"
  ).run();

  // Existing deployments may contain scores from an older methodology or seed
  // snapshot. Recompute them from the same stored facts used by public receipts
  // before serving any request, so totals and explanations cannot disagree.
  const [storedCompanies, storedJobs, storedChanges] = await Promise.all([
    env.DB.prepare(`SELECT ${companyColumns} FROM companies`).all<Company>(),
    env.DB.prepare(`SELECT ${scoreJobColumns} FROM jobs`).all<Job>(),
    env.DB.prepare(`SELECT ${scoreChangeColumns} FROM changes
      WHERE change_type IN ('job_opened', 'job_closed')`).all<ChangeEvent>(),
  ]);
  const calculationTime = new Date().toISOString();
  const scoreStatements = storedCompanies.results.map((company) => {
    const receipts = companyScoreReceipts(
      company,
      storedJobs.results,
      storedChanges.results,
      calculationTime,
      isBoardTracked(company.id)
    );
    const openJobCount = storedJobs.results.filter(
      (job) => job.companyId === company.id && job.status === "verified_open"
    ).length;
    return env.DB.prepare(
      "UPDATE companies SET open_job_count=?, hiring_score=?, evidence_confidence=? WHERE id=?"
    ).bind(
      openJobCount,
      receipts.hiring.value,
      receipts.evidence.value,
      company.id
    );
  });
  if (scoreStatements.length) await env.DB.batch(scoreStatements);
}

function isMissingDatabaseSchema(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /no such (?:table|column)(?::|\s)/i.test(message);
}

async function prepareDatabase() {
  if (!env.DB) throw new Error("D1 binding DB is unavailable.");

  // Sites applies the checked-in Drizzle migrations before serving a deployed
  // version. One compile-time schema probe plus the company existence check
  // replaces the hundreds of schema, backfill, and score-recalculation
  // statements that previously ran on every cold Worker. LIMIT 0 keeps the
  // schema checks read-only while SQLite still resolves every table and column.
  // Every column or table that initializeDatabase adds must be named here:
  // a missing one sends a live database through the idempotent bootstrap once,
  // instead of failing the first query that reads it.
  try {
    const readiness = await env.DB.prepare(`SELECT
      EXISTS(SELECT 1 FROM companies LIMIT 1) as hasCompanies,
      EXISTS(SELECT sector FROM companies LIMIT 0) as companiesReady,
      EXISTS(SELECT linkedin_presence_state, description, visa_sponsorship, work_eligibility,
        min_years, requirements_version, posting_kind, posting_kind_version FROM jobs LIMIT 0) as jobsReady,
      EXISTS(SELECT job_id, source_key, vector FROM job_vectors LIMIT 0) as jobVectorsReady,
      EXISTS(SELECT day, neurons FROM ai_free_usage LIMIT 0) as aiUsageReady,
      EXISTS(SELECT old_id FROM old_job_links LIMIT 0) as oldLinksReady,
      EXISTS(SELECT normalized_canonical_url, description FROM job_observations LIMIT 0) as observationsReady,
      EXISTS(SELECT promoted_job_id FROM hiring_signals LIMIT 0) as signalsReady,
      EXISTS(SELECT run_id FROM hiring_signal_promotions LIMIT 0) as promotionsReady,
      EXISTS(SELECT occurred_at FROM changes LIMIT 0) as changesReady,
      EXISTS(SELECT discovery_cursor FROM investor_sources LIMIT 0) as investorsReady,
      EXISTS(SELECT quarantine_application_id FROM company_sources LIMIT 0) as sourcesReady,
      EXISTS(SELECT company_id FROM company_investors LIMIT 0) as companyInvestorsReady,
      EXISTS(SELECT discovery_version, last_outcome, attempt_count, next_attempt_at
        FROM discovery_queue LIMIT 0) as discoveryReady,
      EXISTS(SELECT candidate_id FROM discovery_queue_investors LIMIT 0) as discoveryInvestorsReady,
      EXISTS(SELECT ready_count FROM discovery_review_batches LIMIT 0) as reviewBatchesReady,
      EXISTS(SELECT fingerprint FROM discovery_candidate_reviews LIMIT 0) as reviewsReady,
      EXISTS(SELECT career_fingerprint FROM startup_domains LIMIT 0) as domainsReady,
      EXISTS(SELECT source_terms_url FROM startup_domain_aliases LIMIT 0) as aliasesReady,
      EXISTS(SELECT related_domain FROM startup_domain_acquisitions LIMIT 0) as acquisitionsReady,
      EXISTS(SELECT observed_website_urls_json FROM startup_domain_evidence LIMIT 0) as evidenceReady,
      EXISTS(SELECT expected_domains FROM startup_domain_imports LIMIT 0) as importsReady,
      EXISTS(SELECT cohort FROM startup_domain_cohorts LIMIT 0) as cohortsReady,
      EXISTS(SELECT completed_at FROM ingestion_runs LIMIT 0) as ingestionReady,
      EXISTS(SELECT response_json FROM refresh_runs LIMIT 0) as refreshReady,
      EXISTS(SELECT source_id FROM ingestion_source_results LIMIT 0) as sourceResultsReady,
      EXISTS(SELECT board_id FROM canonical_source_snapshots LIMIT 0) as snapshotsReady,
      EXISTS(SELECT snapshot_id FROM canonical_snapshot_members LIMIT 0) as snapshotMembersReady,
      EXISTS(SELECT idempotency_key FROM canonical_snapshot_applications LIMIT 0) as snapshotApplicationsReady,
      EXISTS(SELECT clean_miss_count FROM fragile_job_misses LIMIT 0) as fragileMissesReady
    `).first<{ hasCompanies: number }>();
    if (Number(readiness?.hasCompanies || 0) > 0) {
      // Ready databases skip table creation, but must still receive taxonomy
      // corrections when a new classifier is deployed (once per version, not
      // on every cold Worker, which read the whole companies table each time).
      await ensureRefreshScheduleSchema();
      await ensureJobsSearchIndex();
      await backfillCompanySectorsOnce();
      await backfillPostingKindsOnce();
      return;
    }
  } catch (error) {
    if (!isMissingDatabaseSchema(error)) throw error;
  }

  // Empty local databases and recognized legacy schemas retain the idempotent
  // bootstrap path. Transport, authentication, and quota errors stay fatal.
  await initializeDatabase();
  await env.DB.batch(LOOKUP_INDEXES.map((sql) => env.DB.prepare(sql)));
  await ensureRefreshScheduleSchema();
  await ensureJobsSearchIndex();
  await backfillPostingKindsOnce();
}

// The older index without posting_kind (jobs_search_idx) is replaced, not kept
// beside it: it is dropped whenever it is found, also if an older Worker made it
// again after the new one was built. This code never creates it.
/** Without these, one job page read all boards, and each raise in a list read all companies. */
export const LOOKUP_INDEXES = [
  "CREATE INDEX IF NOT EXISTS companies_domain_idx ON companies(domain)",
  "CREATE INDEX IF NOT EXISTS company_sources_company_idx ON company_sources(company_id, enabled)",
];

async function ensureJobsSearchIndex() {
  const found = new Set((await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE name IN (?, ?, 'job_words', 'job_words_changed_company', 'jobs_search_idx')"
  ).bind(JOBS_SEARCH_INDEX_NAME, JOBS_BY_ID_INDEX_NAME).all<{ name: string }>()).results.map((row) => row.name));
  if (!found.has(JOBS_SEARCH_INDEX_NAME)) await env.DB.prepare(JOBS_SEARCH_INDEX).run();
  if (!found.has(JOBS_BY_ID_INDEX_NAME)) await env.DB.prepare(JOBS_BY_ID_INDEX).run();
  // On the live database, drizzle/0040_job_words.sql did this before the first request.
  if (!found.has("job_words") || !found.has("job_words_changed_company")) await env.DB.batch(JOB_WORDS_SQL.map((sql) => env.DB.prepare(sql)));
  if (found.has("jobs_search_idx")) await env.DB.prepare("DROP INDEX IF EXISTS jobs_search_idx").run();
}

/**
 * Classify stored jobs once per POSTING_KIND_VERSION (lib/posting-kind.ts).
 * Reads id and title only; writes only the rows that are not one real role,
 * then one statement marks the rest. New and changed jobs are classified when
 * the refresh stores them.
 */
async function backfillPostingKindsOnce() {
  const key = "posting_kind_backfill";
  let stored: string | null = null;
  try {
    stored = (await env.DB.prepare("SELECT value FROM app_meta WHERE key=?").bind(key)
      .first<{ value: string }>())?.value ?? null;
  } catch (error) {
    if (!isMissingDatabaseSchema(error)) throw error;
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  }
  if (stored === String(POSTING_KIND_VERSION)) return;
  const rows = (await env.DB.prepare("SELECT id, title, posting_kind AS kind FROM jobs WHERE posting_kind_version < ?")
    .bind(POSTING_KIND_VERSION).all<{ id: string; title: string; kind: string }>()).results;
  const updates = rows.flatMap((row) => {
    const kind = postingKind(row.title);
    return kind === row.kind ? [] : [env.DB.prepare("UPDATE jobs SET posting_kind=? WHERE id=?").bind(kind, row.id)];
  });
  for (let index = 0; index < updates.length; index += 50) await env.DB.batch(updates.slice(index, index + 50));
  await env.DB.batch([
    env.DB.prepare("UPDATE jobs SET posting_kind_version=? WHERE posting_kind_version < ?")
      .bind(POSTING_KIND_VERSION, POSTING_KIND_VERSION),
    env.DB.prepare(`INSERT INTO app_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(key, String(POSTING_KIND_VERSION)),
  ]);
}

// Bump when normalizeSector changes so existing rows are reclassified once.
export const SECTOR_BACKFILL_VERSION = "2026-12-19";

async function backfillCompanySectorsOnce() {
  let stored: string | null = null;
  try {
    stored = (await env.DB.prepare("SELECT value FROM app_meta WHERE key='sector_backfill'")
      .first<{ value: string }>())?.value ?? null;
  } catch (error) {
    if (!isMissingDatabaseSchema(error)) throw error;
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
    ).run();
  }
  if (stored === SECTOR_BACKFILL_VERSION) return;
  await backfillCompanySectors();
  await env.DB.prepare(`INSERT INTO app_meta (key, value) VALUES ('sector_backfill', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(SECTOR_BACKFILL_VERSION).run();
}

// Per-board check schedule (lib/refresh-schedule.ts). Additive and run once:
// the probe is a zero-row read when the columns already exist.
async function ensureRefreshScheduleSchema() {
  try {
    await env.DB.prepare(`SELECT content_hash, last_changed_at, check_tier, next_check_at
      FROM company_sources LIMIT 0`).all();
    return;
  } catch (error) {
    if (!isMissingDatabaseSchema(error)) throw error;
  }
  const info = await env.DB.prepare("PRAGMA table_info(company_sources)")
    .all<{ name: string }>();
  const present = new Set(info.results.map((column) => column.name));
  for (const column of ["content_hash", "last_changed_at", "check_tier", "next_check_at"]) {
    if (!present.has(column)) {
      await env.DB.prepare(`ALTER TABLE company_sources ADD COLUMN ${column} TEXT`).run();
    }
  }
  await env.DB.batch([
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS company_sources_next_check_idx
      ON company_sources(enabled, next_check_at)`),
    // The rescore joins changes to jobs by entity_id; without this index each
    // company scanned the whole changes table.
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS changes_entity_idx
      ON changes(entity_id, occurred_at)`),
    // Seed the schedule with each board's last real job change so active
    // boards are not mistaken for dormant ones on the first scheduled run.
    env.DB.prepare(`UPDATE company_sources SET last_changed_at=(
      SELECT MAX(changes.occurred_at) FROM changes
      JOIN jobs ON jobs.id = changes.entity_id
      WHERE jobs.source_id = company_sources.id
        AND changes.change_type IN ('job_opened', 'job_closed')
    ) WHERE last_changed_at IS NULL`),
  ]);
}

export async function ensureDatabase() {
  initialization ??= prepareDatabase().catch((error) => {
    initialization = null;
    throw error;
  });
  await initialization;
}

export async function persistStartupDomainPilot(entries: StartupDomainEntry[]) {
  await ensureDatabase();
  const internalConflicts = registryIdentityConflicts(entries);
  if (internalConflicts.length) {
    throw new Error(`Domain registry identity conflict: ${internalConflicts.join(", ")}`);
  }
  const cohorts = [...new Set(
    entries.map((entry) => entry.pilotCohort).filter(Boolean)
  )];
  if (cohorts.length > 1) {
    throw new Error("A registry import must contain exactly one pilot cohort.");
  }
  const cohort = cohorts[0] || "";
  const importStartedAt = new Date().toISOString();
  if (cohort) {
    await env.DB.prepare(`INSERT INTO startup_domain_imports (
      cohort, expected_domains, persisted_domains, status, started_at,
      completed_at, error_message
    ) VALUES (?, ?, 0, 'running', ?, NULL, NULL)
    ON CONFLICT(cohort) DO UPDATE SET
      expected_domains=excluded.expected_domains, persisted_domains=0,
      status='running', started_at=excluded.started_at,
      completed_at=NULL, error_message=NULL`)
      .bind(cohort, entries.length, importStartedAt)
      .run();
  }
  const [storedDomains, storedAliases] = await Promise.all([
    env.DB.prepare("SELECT canonical_domain as canonicalDomain FROM startup_domains")
      .all<{ canonicalDomain: string }>(),
    env.DB.prepare(`SELECT alias_domain as aliasDomain,
      canonical_domain as canonicalDomain FROM startup_domain_aliases`)
      .all<{ aliasDomain: string; canonicalDomain: string }>(),
  ]);
  const canonicalDomains = new Set(storedDomains.results.map((item) => item.canonicalDomain));
  const aliasOwners = new Map(
    storedAliases.results.map((item) => [item.aliasDomain, item.canonicalDomain])
  );
  for (const entry of entries) {
    const canonicalOwner = aliasOwners.get(entry.canonicalDomain);
    if (canonicalOwner && canonicalOwner !== entry.canonicalDomain) {
      throw new Error(
        `Domain registry identity conflict: canonical_is_existing_alias:${entry.canonicalDomain}`
      );
    }
    for (const alias of entry.aliases) {
      if (canonicalDomains.has(alias.aliasDomain)) {
        throw new Error(
          `Domain registry identity conflict: alias_is_existing_canonical:${alias.aliasDomain}`
        );
      }
      const owner = aliasOwners.get(alias.aliasDomain);
      if (owner && owner !== entry.canonicalDomain) {
        throw new Error(
          `Domain registry identity conflict: alias_has_existing_owner:${alias.aliasDomain}`
        );
      }
    }
  }
  const statements: D1PreparedStatement[] = [];
  for (const entry of entries) {
    const evidence = entry.evidence[0];
    if (!evidence) continue;
    statements.push(env.DB.prepare(`INSERT INTO startup_domains (
      canonical_domain, company_name, website_url, activity_state, review_status,
      pilot_cohort, first_seen_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(canonical_domain) DO UPDATE SET
      company_name=CASE WHEN startup_domains.review_status='verified'
        THEN startup_domains.company_name ELSE excluded.company_name END,
      website_url=CASE WHEN startup_domains.review_status='verified'
        THEN startup_domains.website_url ELSE excluded.website_url END,
      activity_state=CASE WHEN startup_domains.activity_state='unknown'
        THEN excluded.activity_state ELSE startup_domains.activity_state END,
      review_status=CASE WHEN startup_domains.review_status='pending'
        THEN excluded.review_status ELSE startup_domains.review_status END,
      pilot_cohort=COALESCE(startup_domains.pilot_cohort, excluded.pilot_cohort),
      last_seen_at=excluded.last_seen_at
    -- The directory comes 6 times a day with the same 4,359 companies: one write a day is enough.
    WHERE substr(startup_domains.last_seen_at, 1, 10) <> substr(excluded.last_seen_at, 1, 10)
      OR startup_domains.review_status='pending' AND excluded.review_status<>'pending'`).bind(
      entry.canonicalDomain,
      entry.companyName,
      entry.websiteUrl,
      entry.activityState,
      entry.reviewStatus,
      entry.pilotCohort || null,
      evidence.observedAt,
      evidence.observedAt
    ));
    if (cohort) {
      statements.push(env.DB.prepare(`INSERT OR IGNORE INTO startup_domain_cohorts (
        canonical_domain, cohort, included_at
      ) VALUES (?, ?, ?)`).bind(
        entry.canonicalDomain,
        cohort,
        evidence.observedAt
      ));
    }
    for (const item of entry.evidence) {
      statements.push(env.DB.prepare(`INSERT INTO startup_domain_evidence (
        canonical_domain, source_kind, source_id, source_classification,
        evidence_url, permission_status, source_terms_url, observed_at,
        observed_website_urls_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_domain, source_kind, source_id, evidence_url) DO UPDATE SET
        source_classification=excluded.source_classification,
        permission_status=excluded.permission_status,
        source_terms_url=excluded.source_terms_url,
        observed_at=excluded.observed_at,
        observed_website_urls_json=excluded.observed_website_urls_json
      WHERE substr(startup_domain_evidence.observed_at, 1, 10) <> substr(excluded.observed_at, 1, 10)
        OR startup_domain_evidence.permission_status<>excluded.permission_status`).bind(
        entry.canonicalDomain,
        item.sourceKind,
        item.sourceId,
        item.sourceClassification,
        item.evidenceUrl,
        item.permissionStatus,
        item.sourceTermsUrl,
        item.observedAt,
        JSON.stringify(item.observedWebsiteUrls)
      ));
    }
    for (const alias of entry.aliases) {
      statements.push(env.DB.prepare(`INSERT INTO startup_domain_aliases (
        alias_domain, canonical_domain, relation, evidence_url,
        permission_status, source_terms_url, observed_at
      ) VALUES (?, ?, 'alias', ?, ?, ?, ?)
      ON CONFLICT(alias_domain) DO UPDATE SET
        evidence_url=excluded.evidence_url,
        permission_status=excluded.permission_status,
        source_terms_url=excluded.source_terms_url,
        observed_at=excluded.observed_at`).bind(
        alias.aliasDomain,
        entry.canonicalDomain,
        alias.evidenceUrl,
        alias.permissionStatus,
        alias.sourceTermsUrl,
        alias.observedAt
      ));
    }
    for (const acquisition of entry.acquisitions) {
      statements.push(env.DB.prepare(`INSERT INTO startup_domain_acquisitions (
        canonical_domain, related_domain, relation, evidence_url,
        permission_status, source_terms_url, observed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_domain, related_domain, relation, evidence_url) DO UPDATE SET
        permission_status=excluded.permission_status,
        source_terms_url=excluded.source_terms_url,
        observed_at=excluded.observed_at`).bind(
        entry.canonicalDomain,
        acquisition.relatedDomain,
        acquisition.relation,
        acquisition.evidenceUrl,
        acquisition.permissionStatus,
        acquisition.sourceTermsUrl,
        acquisition.observedAt
      ));
    }
  }
  try {
    await batchInChunks(statements);
    let persistedDomains = entries.length;
    if (cohort) {
      // Count only the domains in this batch. Comparing against the whole
      // cohort would fail every request after the first, which capped a cohort
      // at a single request body.
      const domains = entries.map((entry) => entry.canonicalDomain);
      let confirmed = 0;
      // D1 allows at most 100 bound parameters per statement, and the cohort
      // itself takes one of them.
      for (let index = 0; index < domains.length; index += 50) {
        const chunk = domains.slice(index, index + 50);
        const persisted = await env.DB.prepare(`SELECT COUNT(*) as count
          FROM startup_domain_cohorts
          WHERE cohort=? AND canonical_domain IN (${chunk.map(() => "?").join(",")})`)
          .bind(cohort, ...chunk)
          .first<{ count: number }>();
        confirmed += Number(persisted?.count || 0);
      }
      persistedDomains = confirmed;
      if (persistedDomains !== entries.length) {
        throw new Error(
          `Domain registry import incomplete: expected ${entries.length}, persisted ${persistedDomains}.`
        );
      }
      await env.DB.prepare(`UPDATE startup_domain_imports SET
        persisted_domains=?, status='completed', completed_at=?, error_message=NULL
        WHERE cohort=?`).bind(
        persistedDomains,
        new Date().toISOString(),
        cohort
      ).run();
    }
    return {
      domains: persistedDomains,
      evidence: entries.reduce((total, entry) => total + entry.evidence.length, 0),
      aliases: entries.reduce((total, entry) => total + entry.aliases.length, 0),
      acquisitions: entries.reduce((total, entry) => total + entry.acquisitions.length, 0),
      importStatus: cohort ? "completed" as const : "untracked" as const,
    };
  } catch (error) {
    if (cohort) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      await env.DB.prepare(`UPDATE startup_domain_imports SET status='failed',
        error_message=? WHERE cohort=?`).bind(message, cohort).run();
    }
    throw error;
  }
}

export async function registerStartupDomainEvidence(
  input: StartupDomainEvidenceInput,
  pilotCohort = ""
) {
  const pilot = buildStartupDomainPilot([input], 1, pilotCohort);
  if (pilot.entries.length) await persistStartupDomainPilot(pilot.entries);
  return pilot.receipt;
}

export async function claimRefreshRun(runKey: string, requestedAt: string) {
  await ensureDatabase();
  const result = await env.DB.prepare(`INSERT OR IGNORE INTO refresh_runs (
    run_key, requested_at, status
  ) VALUES (?, ?, 'running')`).bind(runKey, requestedAt).run();
  return Number(result.meta.changes || 0) === 1;
}

export async function readRefreshRun<T>(runKey: string) {
  await ensureDatabase();
  const row = await env.DB.prepare(`SELECT completed_at as completedAt,
    http_status as httpStatus, response_json as responseJson
    FROM refresh_runs WHERE run_key=?`).bind(runKey).first<{
      completedAt: string | null;
      httpStatus: number | null;
      responseJson: string | null;
    }>();
  if (!row?.completedAt || !row.responseJson || !row.httpStatus) return null;
  return {
    completed: true,
    httpStatus: row.httpStatus,
    body: JSON.parse(row.responseJson) as T,
  };
}

export async function completeRefreshRun<T>(
  runKey: string,
  response: { httpStatus: number; body: T }
) {
  await ensureDatabase();
  const completedAt = new Date().toISOString();
  const result = await env.DB.prepare(`UPDATE refresh_runs SET completed_at=?, status='completed',
    http_status=?, response_json=? WHERE run_key=? AND status='running'`)
    .bind(completedAt, response.httpStatus, JSON.stringify(response.body), runKey)
    .run();
  if (Number(result.meta.changes || 0) !== 1) {
    throw new Error("Refresh run completion was not durably persisted.");
  }
}

/** All companies, or only those with these ids. */
export async function listCompanies(ids?: string[]): Promise<Company[]> {
  await ensureDatabase();
  const read = <T>(sql: (only: (column: string) => string) => string) => {
    const statement = env.DB.prepare(sql((column) => ids ? `${column} IN (SELECT value FROM json_each(?))` : "1"));
    return (ids ? statement.bind(JSON.stringify(ids)) : statement).all<T>();
  };
  const [result, investors, providers, discovered, boardStatus] = await Promise.all([
    read<Company>((only) => `SELECT ${companyColumns} FROM companies WHERE ${only("id")} ORDER BY hiring_score DESC, name ASC`),
    read<{ companyId: string; name: string }>((only) => `SELECT ci.company_id as companyId, i.name
      FROM company_investors ci JOIN investor_sources i ON i.id=ci.investor_source_id
      WHERE ${only("ci.company_id")} ORDER BY i.name`),
    read<{ companyId: string; provider: string }>((only) => `SELECT company_id as companyId, provider FROM company_sources
      WHERE enabled=1 AND ${only("company_id")} ORDER BY provider`),
    read<{ companyId: string; firstDiscoveredAt: string }>((only) => `SELECT company_id as companyId,
      MIN(first_discovered_at) as firstDiscoveredAt FROM company_sources WHERE ${only("company_id")} GROUP BY company_id`),
    companyDiscoveryStatuses(env.DB, ids),
  ]);
  // One pass over each list: a search per company took too long with thousands of companies.
  const namesOf = (rows: Array<{ companyId: string; name: string }>) => {
    const byCompany = new Map<string, string[]>();
    for (const row of rows) {
      const names = byCompany.get(row.companyId);
      if (names) names.push(row.name);
      else byCompany.set(row.companyId, [row.name]);
    }
    return byCompany;
  };
  const investorsOf = namesOf(investors.results);
  const providersOf = namesOf(providers.results.map((row) => ({ companyId: row.companyId, name: row.provider })));
  const discoveredAt = new Map(discovered.results.map((row) => [row.companyId, row.firstDiscoveredAt]));
  return result.results.map((company) => ({
    ...company,
    discoveryStatus: deriveDiscoveryStatus(boardStatus.byCompany.get(company.id) || []),
    investors: investorsOf.get(company.id) || [],
    providers: providersOf.get(company.id) || [],
    firstDiscoveredAt: discoveredAt.get(company.id) || null,
  }));
}

async function listStoredJobs(includeClosed = false): Promise<Job[]> {
  await ensureDatabase();
  const where = includeClosed ? "" : "WHERE status = 'verified_open'";
  const result = await env.DB.prepare(
    `SELECT ${jobColumns} FROM jobs ${where} ORDER BY first_seen_at DESC`
  ).all<Job>();
  return result.results;
}

export async function listDashboardJobs(limit?: number, includeClosed = false): Promise<DashboardJob[]> {
  await ensureDatabase();
  const query = `SELECT ${dashboardJobColumns} FROM jobs${includeClosed ? "" : " WHERE status='verified_open'"}
    ORDER BY first_seen_at DESC, id ASC${
    limit ? " LIMIT ?" : ""
  }`;
  const statement = env.DB.prepare(query);
  const result = await (limit ? statement.bind(limit) : statement).all<DashboardJob>();
  return result.results.map((job) => ({ ...job, summary: jobSummary(job) }));
}

export type JobSearchResult = {
  jobs: Job[];
  total: number;
  companyCount: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  /** Names in exclude_companies that match no company here. */
  unknownExcludedCompanies: string[];
};

/** In memory for this time, then from the saved copy, which is made again every 30 minutes (lib/home/saved-copy.ts). */
const LOCATIONS_MS = 5 * 60_000;
let knownLocations: { database: D1Database; at: number; load: Promise<string[]> } | null = null;

/** Reading this list means reading every job, and one search with a city asks for it about 10 times. */
function distinctLocations() {
  const database = realDatabase(env.DB), at = Date.now();
  if (knownLocations?.database === database && at - knownLocations.at < LOCATIONS_MS) return knownLocations.load;
  const load = homeCopy(env.DB, "locations", async () =>
    (await env.DB.prepare("SELECT DISTINCT location FROM jobs").all<{ location: string }>()).results.map((row) => row.location));
  const entry = { database, at, load };
  knownLocations = entry;
  load.catch(() => { if (knownLocations === entry) knownLocations = null; });
  return load;
}

async function readJobSearchPlan(input: JobSearchInput, columns: string) {
  const country = input.country;
  const places = findPlaces(input.location);
  const [locations, companies] = await Promise.all([
    country || places ? distinctLocations() : [],
    input.excludeCompanies.length
      ? env.DB.prepare("SELECT id, name, slug, domain FROM companies").all<Pick<Company, "id" | "name" | "slug" | "domain">>().then((rows) => rows.results)
      : [],
  ]);
  const excluded = resolveExcludedCompanies(input.excludeCompanies, companies);
  const countryLocations = country ? locations.filter((location) => matchesCountryFilter(location, country)) : [];
  const placeLocations = places ? locations.filter((location) => places.some((place) => place.pattern.test(location))) : null;
  return { ...buildJobSearchSql(input, columns, countryLocations, excluded.ids, placeLocations, true), excluded };
}

/** The SQL for a job search, with its country and excluded companies looked up. */
export async function planJobSearch(input: JobSearchInput, columns: string) {
  await ensureDatabase();
  return readJobSearchPlan(input, columns);
}

/** How many jobs match, without reading any of them. */
export async function countJobs(input: JobSearchInput) {
  await ensureDatabase();
  const plan = await readJobSearchPlan(input, "jobs.id");
  return Number(await env.DB.prepare(plan.countSql).bind(...plan.bindings).first<number>("total") || 0);
}

/** Is there one? It stops at the first match; a count reads every job. */
export async function anyJob(input: JobSearchInput) {
  await ensureDatabase();
  const plan = await readJobSearchPlan(input, "jobs.id");
  return Boolean(await env.DB.prepare(`${plan.idsSql} LIMIT 1`).bind(...plan.bindings).first());
}

/** Execute the public browser/API job contract in D1, including the full count. */
export async function searchJobs(input: JobSearchInput): Promise<JobSearchResult> {
  await ensureDatabase();
  const { excluded, ...plan } = await readJobSearchPlan(input, "jobs.id, COUNT(*) OVER () AS total");
  const page = (await env.DB.prepare(plan.dataSql).bind(...plan.bindings, input.limit, input.offset)
    .all<{ id: string; total: number }>()).results;
  const total = page.length || !input.offset ? Number(page[0]?.total || 0) : await countJobs(input);
  if (input.offset > total && total > 0) {
    throw new JobSearchError("Requested job page is beyond the matching results.");
  }
  let attached: Job[] = [];
  if (page.length) {
    // Only the jobs of this page and their companies are read in full.
    const rows = await env.DB.prepare(`SELECT ${jobColumns} FROM jobs WHERE jobs.id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(page.map((job) => job.id))).all<Job>();
    const companies = await listCompanies([...new Set(rows.results.map((job) => job.companyId))]);
    const byId = new Map(rows.results.map((job) => [job.id, job]));
    attached = attachCompaniesToJobs(page.flatMap(({ id }) => byId.get(id) || []), companies);
  }
  return {
    jobs: attached,
    total,
    companyCount: new Set(attached.map((job) => job.companyId)).size,
    offset: input.offset,
    limit: input.limit,
    nextOffset: input.offset + attached.length < total ? input.offset + attached.length : null,
    unknownExcludedCompanies: excluded.unknown,
  };
}

type MovementJob = Pick<DashboardJob, "id" | "companyId" | "title" | "canonicalUrl">;

async function listMovementJobs(since: string): Promise<MovementJob[]> {
  await ensureDatabase();
  const result = await env.DB.prepare(
    `SELECT DISTINCT jobs.id, jobs.company_id as companyId, jobs.title,
       jobs.canonical_url as canonicalUrl
     FROM jobs JOIN changes ON changes.entity_id=jobs.id
     WHERE changes.occurred_at >= ?
       AND changes.change_type IN ('job_opened', 'job_closed')`
  ).bind(since).all<MovementJob>();
  return result.results;
}

export type HomepageCoverageMetrics = Pick<CoverageMetrics,
  "verifiedOpenJobs" | "activeCompanies" | "companiesAddedLast7Days" |
  "jobsAddedLast24Hours" | "lastCanonicalRefresh"
> & {
  investorSourceCount: number;
  providerCount: number;
};

async function getHomepageCoverageMetrics(now: Date): Promise<HomepageCoverageMetrics> {
  await ensureDatabase();
  const nowIso = now.toISOString();
  const dayAgo = new Date(now.valueOf() - 86_400_000).toISOString();
  const weekAgo = new Date(now.valueOf() - 7 * 86_400_000).toISOString();
  const row = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM jobs WHERE status='verified_open') as verifiedOpenJobs,
    (SELECT COUNT(DISTINCT company_id) FROM jobs WHERE status='verified_open') as activeCompanies,
    (SELECT COUNT(DISTINCT company_id) FROM company_sources
      WHERE discovery_status='active' AND first_discovered_at >= ?) as companiesAddedLast7Days,
    (SELECT COUNT(*) FROM jobs WHERE status='verified_open' AND posting_kind='role'
      AND first_seen_at >= ? AND first_seen_at <= ?) as jobsAddedLast24Hours,
    (SELECT COUNT(*) FROM investor_sources WHERE enabled=1) as investorSourceCount,
    (SELECT COUNT(DISTINCT provider) FROM company_sources
      WHERE enabled=1 AND discovery_status='active') as providerCount,
    (SELECT MAX(last_successful_at) FROM company_sources
      WHERE enabled=1 AND discovery_status='active') as lastCanonicalRefresh`
  ).bind(weekAgo, dayAgo, nowIso).first<HomepageCoverageMetrics>();
  return {
    verifiedOpenJobs: Number(row?.verifiedOpenJobs || 0),
    activeCompanies: Number(row?.activeCompanies || 0),
    companiesAddedLast7Days: Number(row?.companiesAddedLast7Days || 0),
    jobsAddedLast24Hours: Number(row?.jobsAddedLast24Hours || 0),
    investorSourceCount: Number(row?.investorSourceCount || 0),
    providerCount: Number(row?.providerCount || 0),
    lastCanonicalRefresh: row?.lastCanonicalRefresh || null,
  };
}

function attachCompaniesToJobs(jobs: Job[], companies: Company[]) {
  const companiesById = new Map(companies.map((company) => [company.id, company]));
  return jobs.map((storedJob) => ({
    ...publicJob(storedJob, companiesById.get(storedJob.companyId)?.name),
    company: companiesById.get(storedJob.companyId),
  }));
}

/**
 * Every job that leaves this file goes through here. The employer's text is
 * read for the facts and then dropped: we show and send facts and a link.
 */
function publicJob(job: Job, companyName?: string): Job {
  const skills = skillsNamed(job.description, companyName);
  return {
    ...job,
    description: null,
    descriptionAvailable: false,
    descriptionUrl: job.canonicalUrl,
    market: jobMarket(job),
    skills,
    summary: jobSummary(job, skills),
    summaryTruncated: true,
  };
}

/**
 * Bulk export, page by page: one D1 read of `pageSize` jobs at a time (keyset
 * on id), each written out before the next is read. Building the whole file
 * in memory (all jobs with descriptions, open and closed) exceeded the Worker
 * resource limit (Cloudflare 1102) once the site passed ~10k stored jobs.
 */
export async function* exportJobPages(includeClosed = true, pageSize = 400) {
  await ensureDatabase();
  const companies = await listCompanies();
  const companiesById = new Map(companies.map((company) => [company.id, company]));
  let after = "";
  for (;;) {
    const where = `WHERE jobs.id > ?${includeClosed ? "" : " AND jobs.status = 'verified_open'"}`;
    const statement = env.DB.prepare(
      `SELECT ${jobColumns} FROM jobs ${where} ORDER BY jobs.id ASC LIMIT ?`
    ).bind(after, pageSize);
    const result = await retryWhenOverloaded(() => statement.all<Job>());
    const rows = result.results;
    if (!rows.length) return;
    yield rows.map((row) => ({ ...publicJob(row, companiesById.get(row.companyId)?.name), company: companiesById.get(row.companyId) }));
    if (rows.length < pageSize) return;
    after = rows[rows.length - 1].id;
  }
}

/** Cheap validator for the export: changes when any job row changes. */
export async function jobExportVersion() {
  const { version } = await jobExportStats();
  return version;
}

/** Row count and validator for the export, from one small read. */
export async function jobExportStats() {
  await ensureDatabase();
  const row = await retryWhenOverloaded(() => env.DB.prepare(
    "SELECT COUNT(*) AS n, MAX(last_seen_at) AS seen, MAX(COALESCE(closed_at, '')) AS closed FROM jobs"
  ).first<{ n: number; seen: string | null; closed: string | null }>());
  const count = Number(row?.n || 0);
  return { count, version: `${count}:${row?.seen || ""}:${row?.closed || ""}` };
}

/**
 * The few job columns the intelligence views count and group by. A full read
 * of every job with all columns was about 1.3 KB a row in D1 (69 MB at 51,000
 * jobs on a local copy), above D1's result limit; these columns are about a
 * quarter of that, and the read is split into keyset pages.
 */
const intelligenceJobColumns = `
  jobs.id, jobs.company_id as companyId, jobs.provider, jobs.source, jobs.status, jobs.title,
  jobs.role_family as roleFamily, jobs.location, jobs.remote_status as remoteStatus,
  jobs.employment_type as employmentType, jobs.canonical_url as canonicalUrl,
  jobs.first_seen_at as firstSeenAt, jobs.last_verified_at as lastVerifiedAt,
  jobs.published_at as publishedAt, jobs.closed_at as closedAt
`;
const INTELLIGENCE_PAGE = 5_000;

/**
 * Every job with its company, without posting text and with only the columns
 * the intelligence views use. Other Job fields are empty defaults.
 */
export async function listJobsWithoutText(includeClosed = false): Promise<Job[]> {
  await ensureDatabase();
  const companies = await listCompanies();
  const rows: Job[] = [];
  let after = "";
  for (;;) {
    const where = `WHERE jobs.id > ?${includeClosed ? "" : " AND jobs.status = 'verified_open'"}`;
    const statement = env.DB.prepare(
      `SELECT ${intelligenceJobColumns} FROM jobs ${where} ORDER BY jobs.id ASC LIMIT ?`
    ).bind(after, INTELLIGENCE_PAGE);
    const page = (await retryWhenOverloaded(() => statement.all<Job>())).results;
    rows.push(...page);
    if (page.length < INTELLIGENCE_PAGE) break;
    after = page[page.length - 1].id;
  }
  rows.sort((left, right) => String(right.firstSeenAt).localeCompare(String(left.firstSeenAt)));
  const defaults = {
    externalId: "", sourceId: "", compensation: "", sourceUpdatedAt: null, rawUrl: "",
    discoveryChannel: "", evidenceUrl: "", parserVersion: "", snapshotRunId: "",
    linkedInPresenceState: "unknown", linkedInEvidenceUrl: null, linkedInCheckedAt: null,
    summary: "", visaSponsorship: "not_checked", workEligibility: "not_checked", minYearsExperience: null,
  };
  const jobs = rows.map((job) => ({
    ...defaults,
    ...job,
    description: null,
    descriptionAvailable: false,
    descriptionUrl: job.canonicalUrl,
    market: jobMarket(job),
    summaryTruncated: true,
  })) as Job[];
  return attachCompaniesToJobs(jobs, companies);
}

export async function listJobs(includeClosed = false): Promise<Job[]> {
  const [storedJobs, companies] = await Promise.all([
    listStoredJobs(includeClosed),
    listCompanies(),
  ]);
  const jobs = attachCompaniesToJobs(storedJobs, companies);
  return includeClosed ? jobs : companyDiverseJobs(jobs, companies);
}

export async function getHomepageData(now = new Date()) {
  const since = new Date(now.valueOf() - 30 * 86_400_000).toISOString();
  const [companies, jobs, movementJobs, changes, coverage] = await Promise.all([
    listCompanies(),
    listDashboardJobs(100),
    listMovementJobs(since),
    listHomepageChanges(since),
    getHomepageCoverageMetrics(now),
  ]);
  return {
    companies,
    jobs,
    movementJobs,
    changes,
    coverage,
  };
}

export async function listActiveHiringSignals(now = new Date()): Promise<HiringSignal[]> {
  await ensureDatabase();
  return listActiveHiringSignalRecords(env.DB, now);
}

export async function persistHiringSignals(signals: HiringSignalImport[]) {
  await ensureDatabase();
  return persistHiringSignalRecords(env.DB, signals);
}

export async function promoteSignal(signalId: string) {
  await ensureDatabase();
  return promoteHiringSignal(env.DB, signalId);
}

export async function listOffBoardVerifiedOpenings() {
  await ensureDatabase();
  return listOffBoardVerifiedOpeningRecords(env.DB);
}

export async function listChanges(since?: string): Promise<ChangeEvent[]> {
  await ensureDatabase();
  const query = `SELECT ${changeColumns} FROM changes${since ? " WHERE occurred_at >= ?" : ""}
    ORDER BY occurred_at DESC, id DESC`;
  const statement = env.DB.prepare(query);
  const result = await (since ? statement.bind(since) : statement).all<ChangeEvent>();
  return result.results;
}

async function listHomepageChanges(since: string): Promise<HomepageChangeEvent[]> {
  await ensureDatabase();
  const result = await env.DB.prepare(
    `SELECT changes.id, changes.entity_type as entityType,
       changes.entity_id as entityId, changes.change_type as changeType,
       changes.title, changes.description, changes.occurred_at as occurredAt,
       changes.source_url as sourceUrl, companies.id as companyId,
       companies.name as companyName
     FROM changes
     LEFT JOIN jobs
       ON changes.entity_type='job' AND jobs.id=changes.entity_id
     LEFT JOIN companies
       ON companies.id=CASE
         WHEN changes.entity_type='company' THEN changes.entity_id
         ELSE jobs.company_id
       END
     WHERE changes.occurred_at >= ? OR changes.change_type='funding_announced'
     ORDER BY changes.occurred_at DESC, changes.id DESC`
  ).bind(since).all<HomepageChangeEvent>();
  return result.results;
}

/**
 * Publish verified funding announcements and immediately recompute every
 * affected company's calibrated score. Event ids are source-stable, so daily
 * discovery retries cannot duplicate a movement.
 */
export async function persistFundingDiscoveries(
  discoveries: FundingDiscovery[],
  leads: FundingCompanyLead[] = []
) {
  await ensureDatabase();
  let leadsRegistered = 0;
  for (const lead of leads) {
    const receipt = await registerStartupDomainEvidence(fundingLeadEvidenceInput(lead), "funding-news");
    leadsRegistered += receipt.accepted;
  }
  if (!discoveries.length) {
    return { announcementsAdded: 0, companiesUpdated: 0, scoresUpdated: 0, leadsRegistered };
  }
  const persisted = await persistFundingDiscoveryRecords(env.DB, discoveries);

  // Scores only need job status/verification and open/close events. Reading
  // every job with its description exceeded D1's 50 MB result limit and made
  // every funding run fail from 2026-11-16 on.
  const [companies, jobs, changes] = await Promise.all([
    env.DB.prepare(`SELECT ${companyColumns} FROM companies`).all<Company>(),
    env.DB.prepare(`SELECT ${scoreJobColumns} FROM jobs`).all<Job>(),
    env.DB.prepare(`SELECT ${scoreChangeColumns} FROM changes
      WHERE change_type IN ('job_opened', 'job_closed')`).all<ChangeEvent>(),
  ]);
  const now = new Date().toISOString();
  const affectedIds = new Set(persisted.affectedCompanyIds);
  const scoreStatements = companies.results
    .filter((company) => affectedIds.has(company.id))
    .map((company) => {
      const receipts = companyScoreReceipts(
        company,
        jobs.results,
        changes.results,
        now,
        isBoardTracked(company.id)
      );
      return env.DB.prepare(
        "UPDATE companies SET hiring_score=?, evidence_confidence=? WHERE id=?"
      ).bind(receipts.hiring.value, receipts.evidence.value, company.id);
    });
  if (scoreStatements.length) await env.DB.batch(scoreStatements);
  return {
    announcementsAdded: persisted.announcementsAdded,
    companiesUpdated: persisted.companiesUpdated,
    scoresUpdated: scoreStatements.length,
    leadsRegistered,
  };
}

export async function getCompanyBySlug(slug: string): Promise<Company | null> {
  await ensureDatabase();
  return env.DB.prepare(`SELECT ${companyColumns} FROM companies WHERE slug = ?`)
    .bind(slug)
    .first<Company>();
}

export async function getCompanyById(id: string): Promise<Company | null> {
  await ensureDatabase();
  const company = await env.DB.prepare(`SELECT ${companyColumns} FROM companies WHERE id = ?`)
    .bind(id)
    .first<Company>();
  if (!company) return null;
  const { byCompany } = await companyDiscoveryStatuses(env.DB, [company.id]);
  const boards = byCompany.get(company.id) || [];
  return { ...company, discoveryStatus: deriveDiscoveryStatus(boards), boards };
}

export async function getJobsForCompany(companyId: string): Promise<Job[]> {
  await ensureDatabase();
  const result = await env.DB.prepare(
    `SELECT ${jobColumns} FROM jobs WHERE company_id = ? ORDER BY first_seen_at DESC`
  ).bind(companyId).all<Job>();
  return result.results.map((job) => publicJob(job));
}

export async function getChangesForCompany(companyId: string): Promise<ChangeEvent[]> {
  await ensureDatabase();
  const { results } = await env.DB.prepare(`SELECT ${changeColumns} FROM changes
    WHERE entity_id IN (SELECT id FROM jobs WHERE company_id = ?1 UNION ALL SELECT ?1)
    ORDER BY occurred_at DESC, id DESC`).bind(companyId).all<ChangeEvent>();
  return results;
}

export async function getJobById(id: string): Promise<Job | null> {
  await ensureDatabase();
  const job = await env.DB.prepare(`SELECT ${jobColumns} FROM jobs WHERE id = ?`)
    .bind(id).first<Job>();
  if (!job) return null;
  const company = (await getCompanyById(job.companyId)) || undefined;
  return { ...publicJob(job, company?.name), company };
}

/**
 * Listing dates for one job, from data we already store: careers-page dates
 * plus the matched LinkedIn card (weekly crawl). No paid call here.
 */
export async function getJobListingDates(job: Job) {
  let linkedin: { postedOn: string | null; listedBy: string | null; url: string } | null = null;
  const domain = job.company?.domain;
  if (domain) {
    try {
      const cards = (await env.DB.prepare(`SELECT job_id AS jobId, title, location,
        posted_on AS postedOn, url FROM linkedin_postings WHERE company_domain = ?
        ORDER BY last_seen_at DESC LIMIT 200`).bind(domain).all<LinkedInCard>()).results || [];
      const card = matchLinkedInCard(job, cards);
      if (card) {
        const anchors = (await env.DB.prepare(`SELECT job_id AS jobId, MIN(posted_on) AS postedOn
          FROM linkedin_postings WHERE posted_on IS NOT NULL AND CAST(job_id AS INTEGER) >= CAST(? AS INTEGER)
          GROUP BY job_id ORDER BY postedOn LIMIT 1`).bind(card.jobId).all<LinkedInAnchor>()).results || [];
        linkedin = {
          postedOn: card.postedOn,
          listedBy: linkedInListedBy(card.jobId, [...LINKEDIN_ID_ANCHORS, ...anchors]),
          url: card.url,
        };
      }
    } catch {
      // linkedin_postings exists only after the first radar run; dates then come from the careers page.
    }
  }
  return listingDates({ ...job, linkedin });
}

export function apiEnvelope<T>(data: T, cursor = new Date().toISOString()) {
  return {
    schema_version: "1.0",
    generated_at: new Date().toISOString(),
    cursor,
    license: "CC BY 4.0 applies only to project-owned material; source rights remain with their owners.",
    data,
  };
}

// Coverage runs about 20 counting queries (some read ~36k rows each) and many
// pages and agent tools ask for it. D1 statistics on 2026-12-23 showed these
// counts run over 1,000 times a day and add to D1 overloads. One result per
// Worker instance is shared for a minute; the numbers move only with refreshes.
const COVERAGE_TTL_MS = 60_000;
let coverageCache: { at: number; load: Promise<CoverageMetrics> } | null = null;

export async function getCoverageMetrics(now?: Date): Promise<CoverageMetrics> {
  if (now) return computeCoverageMetrics(now);
  const at = Date.now();
  if (coverageCache && at - coverageCache.at < COVERAGE_TTL_MS) return coverageCache.load;
  const entry = { at, load: computeCoverageMetrics(new Date(at)) };
  coverageCache = entry;
  entry.load.catch(() => {
    if (coverageCache === entry) coverageCache = null;
  });
  return entry.load;
}

async function computeCoverageMetrics(now: Date): Promise<CoverageMetrics> {
  await ensureDatabase();
  const nowIso = now.toISOString();
  const dayAgo = new Date(now.valueOf() - 86_400_000).toISOString();
  const weekAgo = new Date(now.valueOf() - 7 * 86_400_000).toISOString();
  const sixHoursAgo = new Date(now.valueOf() - 6 * 3_600_000).toISOString();
  const queuePermissionSql = discoveryPermissionSql("q");
  const queueRunnableSql = discoveryRunnableSql("q");
  const staleResolvingCutoff = new Date(now.valueOf() - 60 * 60 * 1_000).toISOString();
  const queueRunnableBindings = [
    DISCOVERY_PIPELINE_VERSION,
    staleResolvingCutoff,
    nowIso,
  ] as const;
  const [totals, activeSignals, offBoardVerified, recentCompanies, recentDayCompanies, recentJobs, investors, providers, failures, discoveryFailures, discovery, refresh, latestCompany, registry, discoveryQueue, reviewReasons, outcomeCounts, sourceCoverage] =
    await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) as jobs, COUNT(DISTINCT company_id) as companies
        FROM jobs WHERE status='verified_open'`).first<{ jobs: number; companies: number }>(),
      env.DB.prepare(`SELECT COUNT(*) as count FROM hiring_signals
        WHERE status='active' AND expires_at > ?`)
        .bind(nowIso).first<{ count: number }>(),
      env.DB.prepare(`SELECT COUNT(DISTINCT promotion.job_id) as openings,
        COUNT(DISTINCT promotion.company_id) as companies
        FROM hiring_signal_promotions promotion
        CROSS JOIN jobs ON jobs.id=promotion.job_id
        WHERE jobs.status='verified_open'`).first<{
          openings: number;
          companies: number;
        }>(),
      env.DB.prepare(`SELECT COUNT(DISTINCT company_id) as count FROM company_sources
        WHERE discovery_status='active' AND first_discovered_at >= ?`).bind(weekAgo).first<{ count: number }>(),
      env.DB.prepare(`SELECT COUNT(DISTINCT company_id) as count FROM company_sources
        WHERE discovery_status='active' AND first_discovered_at >= ?`).bind(dayAgo).first<{ count: number }>(),
      env.DB.prepare(`SELECT COUNT(*) as count FROM jobs
        WHERE status='verified_open' AND posting_kind='role' AND first_seen_at >= ? AND first_seen_at <= ?`)
        .bind(dayAgo, nowIso).first<{ count: number }>(),
      env.DB.prepare(`SELECT i.name, COUNT(DISTINCT ci.company_id) as count
        FROM investor_sources i LEFT JOIN company_investors ci ON ci.investor_source_id=i.id
        WHERE i.enabled=1 GROUP BY i.id ORDER BY i.name`).all<{ name: string; count: number }>(),
      env.DB.prepare(`SELECT provider, COUNT(DISTINCT company_id) as count FROM company_sources
        WHERE enabled=1 AND discovery_status='active' GROUP BY provider ORDER BY provider`)
        .all<{ provider: string; count: number }>(),
      env.DB.prepare(`SELECT id as sourceId, provider, last_error as lastError,
        consecutive_failures as consecutiveFailures, last_successful_at as lastSuccessfulAt
        FROM company_sources WHERE enabled=1 AND last_error IS NOT NULL ORDER BY id`)
        .all<CoverageMetrics["sourceFailures"][number]>(),
      env.DB.prepare(`SELECT id as sourceId, last_error as lastError,
        last_successful_at as lastSuccessfulAt FROM investor_sources
        WHERE enabled=1 AND last_error IS NOT NULL ORDER BY id`)
        .all<CoverageMetrics["discoverySourceFailures"][number]>(),
      env.DB.prepare(`SELECT MAX(completed_at) as value FROM ingestion_runs`)
        .first<{ value: string | null }>(),
      env.DB.prepare(`SELECT MAX(last_successful_at) as value FROM company_sources
        WHERE enabled=1 AND discovery_status='active'`)
        .first<{ value: string | null }>(),
      env.DB.prepare(`SELECT MAX(first_discovered_at) as value FROM company_sources
        WHERE discovery_status='active'`).first<{ value: string | null }>(),
      env.DB.prepare(`SELECT
        COUNT(*) as total,
        (SELECT COUNT(*) FROM startup_domain_cohorts memberships
          JOIN startup_domain_imports imports ON imports.cohort=memberships.cohort
          WHERE imports.status='completed') as pilot,
        SUM(CASE WHEN review_status='pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN review_status='verified' AND activity_state='active' THEN 1 ELSE 0 END)
          as verifiedActive,
        SUM(CASE WHEN review_status='rejected' THEN 1 ELSE 0 END) as rejected,
        SUM(CASE WHEN review_status='pending' AND company_id IS NULL THEN 1 ELSE 0 END)
          as promotionUniverse,
        SUM(CASE WHEN review_status='pending' AND company_id IS NULL
          AND EXISTS (SELECT 1 FROM startup_domain_evidence evidence
          WHERE evidence.canonical_domain=startup_domains.canonical_domain
            AND evidence.permission_status='permitted') THEN 1 ELSE 0 END) as eligibleForPromotion,
        SUM(CASE WHEN review_status='pending' AND company_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM startup_domain_evidence evidence
          WHERE evidence.canonical_domain=startup_domains.canonical_domain
            AND evidence.permission_status='permitted') THEN 1 ELSE 0 END) as permissionExcluded,
        SUM(CASE WHEN review_status='pending' AND company_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM discovery_queue queue
            WHERE queue.normalized_domain=startup_domains.canonical_domain)
          AND EXISTS (SELECT 1 FROM startup_domain_evidence evidence
            WHERE evidence.canonical_domain=startup_domains.canonical_domain
              AND evidence.permission_status='permitted') THEN 1 ELSE 0 END)
          as eligibleNeverQueued,
        SUM(CASE WHEN review_status='pending' AND company_id IS NULL
          AND EXISTS (SELECT 1 FROM discovery_queue queue
            WHERE queue.normalized_domain=startup_domains.canonical_domain)
          AND EXISTS (SELECT 1 FROM startup_domain_evidence evidence
            WHERE evidence.canonical_domain=startup_domains.canonical_domain
              AND evidence.permission_status='permitted') THEN 1 ELSE 0 END)
          as eligibleQueued
        FROM startup_domains`).first<{
          total: number;
          pilot: number;
          pending: number;
          verifiedActive: number;
          rejected: number;
          promotionUniverse: number;
          eligibleForPromotion: number;
          permissionExcluded: number;
          eligibleNeverQueued: number;
          eligibleQueued: number;
        }>(),
      env.DB.prepare(`SELECT
        COUNT(*) as total,
        SUM(CASE WHEN ${queuePermissionSql} THEN 1 ELSE 0 END) as autoEligible,
        SUM(CASE WHEN NOT ${queuePermissionSql} THEN 1 ELSE 0 END) as permissionExcluded,
        SUM(CASE WHEN ${queueRunnableSql} THEN 1 ELSE 0 END) as readyToProcess,
        SUM(CASE WHEN q.status='resolving' THEN 1 ELSE 0 END) as inProgress,
        SUM(CASE WHEN q.status='discovered' THEN 1 ELSE 0 END) as discovered,
        SUM(CASE WHEN q.status='canonical_source_found' THEN 1 ELSE 0 END) as canonicalSourceFound,
        SUM(CASE WHEN q.status='needs_review' THEN 1 ELSE 0 END) as needsReview,
        SUM(CASE WHEN q.status='needs_review' AND COALESCE(q.discovery_version, '') <> ?
          AND ${queuePermissionSql}
          AND NOT EXISTS (SELECT 1 FROM discovery_candidate_reviews review
            WHERE review.candidate_id=q.id
              AND review.status NOT IN ('rejected','activated'))
          THEN 1 ELSE 0 END) as staleNeedsReview,
        SUM(CASE WHEN q.status='active' THEN 1 ELSE 0 END) as active,
        SUM(CASE WHEN q.status='unsupported' THEN 1 ELSE 0 END) as unsupported,
        SUM(CASE WHEN q.status='rejected' THEN 1 ELSE 0 END) as rejected,
        SUM(CASE WHEN ${queuePermissionSql}
          AND q.last_attempted_at IS NULL THEN 1 ELSE 0 END) as neverAttempted,
        SUM(CASE WHEN ${queuePermissionSql}
          AND EXISTS (SELECT 1 FROM discovery_candidate_reviews review
            WHERE review.candidate_id=q.id
              AND review.status NOT IN ('rejected','activated')) THEN 1 ELSE 0 END) as reviewGated,
        SUM(CASE WHEN ${queuePermissionSql}
          AND q.next_attempt_at IS NOT NULL AND q.next_attempt_at <= ?
          AND q.status IN ('discovered','canonical_source_found') THEN 1 ELSE 0 END) as retryDue,
        SUM(CASE WHEN ${queuePermissionSql}
          AND q.next_attempt_at > ?
          AND q.status IN ('discovered','canonical_source_found') THEN 1 ELSE 0 END) as retryDeferred,
        MIN(CASE WHEN ${queueRunnableSql} THEN first_discovered_at END) as oldestReadyAt
        FROM discovery_queue q`).bind(
          ...queueRunnableBindings,
          DISCOVERY_PIPELINE_VERSION,
          nowIso,
          nowIso,
          ...queueRunnableBindings
        ).first<{
          total: number;
          autoEligible: number;
          permissionExcluded: number;
          readyToProcess: number;
          inProgress: number;
          discovered: number;
          canonicalSourceFound: number;
          needsReview: number;
          staleNeedsReview: number;
          active: number;
          unsupported: number;
          rejected: number;
          neverAttempted: number;
          reviewGated: number;
          retryDue: number;
          retryDeferred: number;
          oldestReadyAt: string | null;
        }>(),
      env.DB.prepare(`SELECT COALESCE(last_error, 'unspecified') as reason,
        COUNT(*) as count FROM discovery_queue q WHERE status='needs_review'
          AND ${queuePermissionSql}
        GROUP BY COALESCE(last_error, 'unspecified') ORDER BY count DESC, reason`)
        .all<{ reason: string; count: number }>(),
      env.DB.prepare(`SELECT COALESCE(last_outcome, 'unattempted') as outcome,
        COUNT(*) as count FROM discovery_queue q WHERE ${queuePermissionSql}
        GROUP BY COALESCE(last_outcome, 'unattempted') ORDER BY count DESC, outcome`)
        .all<{ outcome: string; count: number }>(),
      env.DB.prepare(`SELECT
        COUNT(*) as configured,
        SUM(CASE WHEN discovery_status='active' AND last_error IS NULL
          AND last_successful_at >= ? THEN 1 ELSE 0 END) as healthy,
        SUM(CASE WHEN last_error IS NOT NULL THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN last_successful_at IS NULL OR last_successful_at < ? THEN 1 ELSE 0 END) as stale,
        SUM(CASE WHEN discovery_status='quarantined' THEN 1 ELSE 0 END) as quarantined
        FROM company_sources WHERE enabled=1`).bind(sixHoursAgo, sixHoursAgo).first<{
          configured: number;
          healthy: number;
          failed: number;
          stale: number;
          quarantined: number;
        }>(),
    ]);
  const daysWithoutGrowth = latestCompany?.value
    ? Math.max(0, Math.floor((now.valueOf() - Date.parse(latestCompany.value)) / 86_400_000))
    : 0;
  const investorRelationshipCount = investors.results.reduce(
    (sum, item) => sum + Number(item.count || 0), 0
  );
  const signalCount = Number(activeSignals?.count || 0);
  const offBoardOpeningCount = Number(offBoardVerified?.openings || 0);
  return {
    verifiedOpenJobs: Number(totals?.jobs || 0),
    activeHiringSignals: signalCount,
    offBoardVerifiedOpenings: offBoardOpeningCount,
    offBoardVerifiedCompanies: Number(offBoardVerified?.companies || 0),
    activeCompanies: Number(totals?.companies || 0),
    companiesAddedLast7Days: Number(recentCompanies?.count || 0),
    companiesAddedLast1Day: Number(recentDayCompanies?.count || 0),
    jobsAddedLast24Hours: Number(recentJobs?.count || 0),
    lastDiscoveryRun: discovery?.value || null,
    lastCanonicalRefresh: refresh?.value || null,
    consecutiveDaysWithoutCompanyGrowth: daysWithoutGrowth,
    companyGrowthWarning: Number(registry?.pending || 0) > 0 && daysWithoutGrowth >= 3,
    capabilityAvailability: {
      investorFiltering: {
        status: investorRelationshipCount > 0 ? "available" : "unavailable",
        relationshipCount: investorRelationshipCount,
        reason: investorRelationshipCount > 0
          ? "Permitted investor-company relationships are published."
          : "No permitted investor-company relationships are currently published; investor filters return no matches.",
      },
      hiringSignals: {
        status: signalCount > 0 ? "available" : "dormant",
        activeCount: signalCount,
        reason: signalCount > 0
          ? "Active, unexpired off-board hiring signals are published."
          : "The evidence surface is configured but currently has no active, unexpired records.",
      },
      offBoardOpenings: {
        status: offBoardOpeningCount > 0 ? "available" : "dormant",
        verifiedOpenCount: offBoardOpeningCount,
        reason: offBoardOpeningCount > 0
          ? "Verified-open jobs promoted from permitted off-board evidence are published."
          : "The promotion surface is configured but currently has no verified-open records.",
      },
    },
    discoveryFunnel: {
      pipelineVersion: DISCOVERY_PIPELINE_VERSION,
      registry: {
        total: Number(registry?.total || 0),
        pending: Number(registry?.pending || 0),
        verifiedActive: Number(registry?.verifiedActive || 0),
        rejected: Number(registry?.rejected || 0),
        promotionUniverse: Number(registry?.promotionUniverse || 0),
        eligibleForPromotion: Number(registry?.eligibleForPromotion || 0),
        permissionExcluded: Number(registry?.permissionExcluded || 0),
        eligibleNeverQueued: Number(registry?.eligibleNeverQueued || 0),
        eligibleQueued: Number(registry?.eligibleQueued || 0),
      },
      queue: {
        total: Number(discoveryQueue?.total || 0),
        autoEligible: Number(discoveryQueue?.autoEligible || 0),
        permissionExcluded: Number(discoveryQueue?.permissionExcluded || 0),
        readyToProcess: Number(discoveryQueue?.readyToProcess || 0),
        inProgress: Number(discoveryQueue?.inProgress || 0),
        discovered: Number(discoveryQueue?.discovered || 0),
        canonicalSourceFound: Number(discoveryQueue?.canonicalSourceFound || 0),
        needsReview: Number(discoveryQueue?.needsReview || 0),
        staleNeedsReview: Number(discoveryQueue?.staleNeedsReview || 0),
        active: Number(discoveryQueue?.active || 0),
        unsupported: Number(discoveryQueue?.unsupported || 0),
        rejected: Number(discoveryQueue?.rejected || 0),
        neverAttempted: Number(discoveryQueue?.neverAttempted || 0),
        reviewGated: Number(discoveryQueue?.reviewGated || 0),
        retryDue: Number(discoveryQueue?.retryDue || 0),
        retryDeferred: Number(discoveryQueue?.retryDeferred || 0),
        outcomes: Object.fromEntries(
          outcomeCounts.results.map((item) => [item.outcome, Number(item.count)])
        ),
      },
      needsReviewReasons: reviewReasons.results.reduce<Record<string, number>>((all, item) => {
        // An error text can name a board or a company, so all of those count as one reason.
        const reason = /^[a-z0-9_]+$/.test(item.reason) ? item.reason : "board_error";
        return { ...all, [reason]: (all[reason] || 0) + Number(item.count) };
      }, {}),
      oldestReadyAt: discoveryQueue?.oldestReadyAt || null,
    },
    startupDomains: Number(registry?.total || 0),
    pilotStartupDomains: Number(registry?.pilot || 0),
    pendingStartupDomains: Number(registry?.pending || 0),
    verifiedActiveStartupDomains: Number(registry?.verifiedActive || 0),
    investors: Object.fromEntries(investors.results.map((item) => [item.name, Number(item.count)])),
    providers: Object.fromEntries(providers.results.map((item) => [item.provider, Number(item.count)])),
    sourceCoverage: {
      configured: Number(sourceCoverage?.configured || 0),
      healthy: Number(sourceCoverage?.healthy || 0),
      failed: Number(sourceCoverage?.failed || 0),
      stale: Number(sourceCoverage?.stale || 0),
      quarantined: Number(sourceCoverage?.quarantined || 0),
    },
    sourceFailures: failures.results,
    discoverySourceFailures: discoveryFailures.results,
  };
}
