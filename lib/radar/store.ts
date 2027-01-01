/**
 * D1 persistence for the radar. Every function takes the database handle so
 * it runs the same against Cloudflare D1, Miniflare in tests, or any SQLite
 * adapter exposing the D1 prepare/bind/all/run/batch surface.
 */
import { shownStatements } from "../home/people-hiring-pick";
import { isPublicSource, withoutRemoved } from "../people/links";
import { ensurePeopleSchema, handleHash, NOT_REMOVED, POST_DAYS, readStatements } from "../people/store";
import type { ForecastScore, FrozenForecast, ModelScore, NextRolesForecast } from "./next-roles";
import { LINKEDIN_DATES_STATEMENT, NEXT_ROLE_SCHEMA_STATEMENT, NEXT_ROLE_SCORES_STATEMENT, RADAR_SCHEMA_STATEMENTS, RADAR_UPGRADE_COLUMNS } from "./schema-sql";
import { companyKey, mergeRaises, normalizeCompanyName, type RaiseRecord } from "./raises";
import { likelyRoles } from "../likely-roles";
import { QUIET_RAISE } from "../quiet-raise";
import { ONLY_A_POST, WRONG_GUESS } from "../raise-jobs";
import { roundsOf, type RoundRange } from "../raise-rounds";
import { addChecks } from "./raise-checks";
import type { XPost, XPostClass } from "./x-signals";
import type { LinkedInPosting } from "./linkedin";
import { monthKey, type SpendKind } from "./spend";
import { FREE_CHECK_SCHEMA_STATEMENTS } from "./free-check/schema-sql";
import { discoveryCandidateId } from "./domain-resolve";
import { realDatabase } from "../watched-db";

const ready = new WeakSet<object>();

export async function ensureRadarSchema(db: D1Database) {
  if (ready.has(realDatabase(db))) return;
  await db.batch([...RADAR_SCHEMA_STATEMENTS, NEXT_ROLE_SCHEMA_STATEMENT, NEXT_ROLE_SCORES_STATEMENT, LINKEDIN_DATES_STATEMENT].map((statement) => db.prepare(statement)));
  for (const table of new Set(RADAR_UPGRADE_COLUMNS.map((item) => item.table))) {
    const info = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    const have = new Set(info.results.map((row) => row.name));
    for (const item of RADAR_UPGRADE_COLUMNS.filter((entry) => entry.table === table && !have.has(entry.column))) {
      try { await db.prepare(item.ddl).run(); } catch (error) {
        if (!/duplicate column/i.test((error as Error).message)) throw error; // a concurrent request added it
      }
    }
  }
  ready.add(realDatabase(db));
}

function chunks<T>(items: T[], size: number) {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

type RaiseRow = {
  id: string; company_name: string; company_domain: string | null; round_type: string;
  round_inferred: number; amount_usd: number | null; announced_on: string; source_kind: string;
  source_url: string; evidence_json: string; investors_json: string; industry: string | null;
  region: string | null; country: string | null; confidence: number; first_seen_at: string;
  confirmed_by: string | null; confirmed_at: string | null; confirm_status: string | null;
};

function rowToRaise(row: RaiseRow): RaiseRecord & { evidence: string[] } {
  const evidence = JSON.parse(row.evidence_json || "[]") as string[];
  return {
    id: row.id,
    companyName: row.company_name,
    companyDomain: row.company_domain,
    roundType: row.round_type as RaiseRecord["roundType"],
    roundInferred: Boolean(row.round_inferred),
    amountUsd: row.amount_usd,
    announcedOn: row.announced_on,
    sourceKind: row.source_kind as RaiseRecord["sourceKind"],
    sourceUrl: row.source_url,
    evidenceUrl: evidence[0] || row.source_url,
    evidence,
    investors: JSON.parse(row.investors_json || "[]"),
    industry: row.industry,
    region: row.region,
    country: row.country as RaiseRecord["country"],
    confidence: row.confidence,
    confirmedBy: row.confirmed_by ?? null,
    confirmedAt: row.confirmed_at ?? null,
    confirmStatus: (row.confirm_status ?? null) as RaiseRecord["confirmStatus"],
  };
}

/** Merge incoming raises with stored ones for the same companies, then upsert. */
export async function persistRaises(db: D1Database, incoming: RaiseRecord[], now = new Date().toISOString()) {
  await ensureRadarSchema(db);
  const domains = [...new Set(incoming.map((raise) => raise.companyDomain).filter((value): value is string => Boolean(value)))];
  const names = [...new Set(incoming.map((raise) => normalizeCompanyName(raise.companyName)).filter(Boolean))];
  const existing: Array<RaiseRecord & { evidence: string[] }> = [];
  const lookups: Array<[string, string[]]> = [["company_domain", domains], ["name_key", names]];
  for (const [column, values] of lookups) {
    for (const group of chunks(values, 80)) {
      const rows = await db.prepare(`SELECT * FROM raises WHERE ${column} IN (${group.map(() => "?").join(",")})`)
        .bind(...group).all<RaiseRow>();
      existing.push(...rows.results.map(rowToRaise));
    }
  }
  const seen = new Set<string>();
  const unique = existing.filter((row) => !seen.has(row.id!) && seen.add(row.id!));
  const merged = mergeRaises([...unique, ...await withoutRemoved(db, incoming)]);
  const firstSeen = new Map(unique.map((row) => [row.id!, now]));
  const statements = merged.map((raise) => db.prepare(`INSERT INTO raises (
      id, company_name, company_domain, company_key, name_key, round_type, round_inferred, amount_usd,
      announced_on, source_kind, source_url, evidence_json, investors_json, industry, region,
      country, confidence, first_seen_at, updated_at, confirmed_by, confirmed_at, confirm_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET company_name=excluded.company_name, name_key=excluded.name_key,
      company_domain=excluded.company_domain, company_key=excluded.company_key,
      round_type=excluded.round_type, round_inferred=excluded.round_inferred,
      amount_usd=excluded.amount_usd, announced_on=excluded.announced_on,
      source_kind=excluded.source_kind, source_url=excluded.source_url,
      evidence_json=excluded.evidence_json, investors_json=excluded.investors_json,
      industry=excluded.industry, region=excluded.region, country=excluded.country,
      confidence=excluded.confidence, updated_at=excluded.updated_at,
      confirmed_by=COALESCE(excluded.confirmed_by, raises.confirmed_by),
      confirmed_at=COALESCE(excluded.confirmed_at, raises.confirmed_at),
      confirm_status=COALESCE(excluded.confirm_status, raises.confirm_status)`).bind(
    raise.id!, raise.companyName, raise.companyDomain, companyKey(raise), normalizeCompanyName(raise.companyName), raise.roundType,
    raise.roundInferred ? 1 : 0, raise.amountUsd, raise.announcedOn, raise.sourceKind,
    raise.sourceUrl, JSON.stringify(raise.evidence.slice(0, 10)), JSON.stringify(raise.investors.slice(0, 20)),
    raise.industry, raise.region, raise.country, raise.confidence,
    firstSeen.get(raise.id!) || now, now, raise.confirmedBy ?? null, raise.confirmedAt ?? null, raise.confirmStatus ?? null,
  ));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return { stored: merged.length, mergedWithExisting: unique.length };
}

export async function listRecentRaises(db: D1Database, options: { days: number; limit: number; offset: number; now?: Date; quiet?: boolean; rounds?: RoundRange | null; named?: boolean }) {
  await ensureRadarSchema(db);
  const now = options.now || new Date();
  const since = new Date(now.getTime() - options.days * 86_400_000).toISOString().slice(0, 10);
  const where = ["r.announced_on >= ?", "(r.country IS NULL OR r.country IN ('US','CA'))", `NOT ${ONLY_A_POST}`];
  const binds: Array<string | number> = [since];
  if (options.quiet) where.push(QUIET_RAISE);
  if (options.named) where.push("r.round_inferred = 0");
  if (options.rounds) {
    const rounds = roundsOf(options.rounds);
    where.push(`r.round_type IN (${rounds.map(() => "?").join(",")})`);
    binds.push(...rounds);
    where.push(`NOT ${WRONG_GUESS}`);
  }
  const rows = await db.prepare(`SELECT r.*, ${QUIET_RAISE} AS quiet, ${WRONG_GUESS} AS wrong_guess,
      (SELECT roles_json FROM tracker_snapshots WHERE company_domain = r.company_domain) AS roles_json
    FROM raises r WHERE ${where.join(" AND ")}
    ORDER BY r.announced_on DESC, r.company_name, r.id LIMIT ? OFFSET ?`)
    .bind(...binds, options.limit, options.offset).all<RaiseRow & { quiet: number; wrong_guess: number; roles_json: string | null }>();
  return addChecks(db, rows.results.map((row) => ({ ...rowToRaise(row), row, evidence: rowToRaise(row).evidence.filter(isPublicSource) })).filter((raise) => raise.evidence.length).map((raise) => {
    // Only the tested forecast of the company itself; the general lists stay on the page.
    const likely = likelyRoles(readNextRoles(raise.row.roles_json), raise, now);
    return {
      id: raise.id, company_name: raise.companyName, company_domain: raise.companyDomain,
      round_type: raise.row.wrong_guess ? "unknown" : raise.roundType, round_inferred: raise.roundInferred && !raise.row.wrong_guess, amount_usd: raise.amountUsd,
      announced_on: raise.announcedOn, source_kind: raise.sourceKind, evidence: raise.evidence,
      investors: raise.investors, industry: raise.industry, region: raise.region,
      country: raise.country, confidence: raise.confidence,
      confirmed_by: raise.confirmedBy ?? null, confirmed_at: raise.confirmedAt ?? null, confirm_status: raise.confirmStatus ?? null,
      quiet: Boolean(raise.row.quiet),
      likely_next_roles: likely?.kind === "forecast" ? likely.roles.map((item) => ({ role: item.role, percent: item.percent, listed_now: item.listedNow })) : null,
    };
  }));
}

export async function persistXPosts(db: D1Database, rows: Array<{ post: XPost; label: XPostClass; companyDomain: string | null; jobLinks: string[] }>, now = new Date().toISOString()) {
  await ensureRadarSchema(db);
  await ensurePeopleSchema(db);
  const statements = await Promise.all(rows.map(async ({ post, label, companyDomain, jobLinks }) => db.prepare(`INSERT INTO x_posts (
      id, url, author_handle, company_domain, company_name, posted_at, text, kind, roles_json,
      job_links_json, classifier, confidence, observed_at
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${NOT_REMOVED}
    ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, roles_json=excluded.roles_json,
      company_domain=COALESCE(excluded.company_domain, x_posts.company_domain),
      company_name=COALESCE(excluded.company_name, x_posts.company_name),
      classifier=excluded.classifier, confidence=excluded.confidence`).bind(
    post.id, post.url, post.authorHandle, companyDomain, label.companyName, post.postedAt,
    "", label.kind, JSON.stringify(label.roles), JSON.stringify(jobLinks),
    label.classifier, Math.round(label.confidence), now, await handleHash(post.authorHandle),
  )));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return statements.length;
}

/** Keeps every posted date of a job number: linkedin_postings holds only the newest one. */
const keepLinkedInDate = (db: D1Database, jobId: string, postedOn: string, seenAt: string) =>
  db.prepare("INSERT OR IGNORE INTO linkedin_posting_dates (job_id, posted_on, first_seen_at) VALUES (?, ?, ?)").bind(jobId, postedOn, seenAt);

export async function persistLinkedInPostings(db: D1Database, rows: Array<LinkedInPosting & { companyDomain: string }>, now = new Date().toISOString()) {
  await ensureRadarSchema(db);
  const statements = rows.map((row) => db.prepare(`INSERT INTO linkedin_postings (
      job_id, company_domain, company_name, title, location, posted_on, url, first_seen_at, last_seen_at, reposted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET last_seen_at=excluded.last_seen_at, title=excluded.title,
      location=excluded.location, reposted=CASE WHEN excluded.reposted = 1 OR linkedin_postings.reposted = 1 THEN 1 ELSE COALESCE(excluded.reposted, linkedin_postings.reposted) END,
      posted_on=COALESCE(excluded.posted_on, linkedin_postings.posted_on)`).bind(
    row.jobId, row.companyDomain, row.companyName, row.title, row.location, row.postedOn, row.url, now, now,
    row.reposted === undefined || row.reposted === null ? null : row.reposted ? 1 : 0,
  ));
  const dates = rows.flatMap((row) => row.postedOn ? [keepLinkedInDate(db, row.jobId, row.postedOn, now)] : []);
  for (const group of chunks([...statements, ...dates], 50)) await db.batch(group);
  return statements.length;
}

export async function persistHeadcount(db: D1Database, rows: Array<{ companyDomain: string; observedOn: string; employeeCount: number; source: string; sourceUrl: string }>) {
  await ensureRadarSchema(db);
  const statements = rows.map((row) => db.prepare(`INSERT OR REPLACE INTO headcount_snapshots (
      company_domain, observed_on, employee_count, source, source_url) VALUES (?, ?, ?, ?, ?)`)
    .bind(row.companyDomain, row.observedOn, row.employeeCount, row.source, row.sourceUrl));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return statements.length;
}

export async function persistProfiles(db: D1Database, rows: Array<{ companyDomain: string; xHandle: string | null; linkedinUrl: string | null }>, now = new Date().toISOString()) {
  await ensureRadarSchema(db);
  const statements = rows.map((row) => db.prepare(`INSERT INTO company_profiles (company_domain, x_handle, linkedin_url, checked_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(company_domain) DO UPDATE SET
      x_handle=COALESCE(excluded.x_handle, company_profiles.x_handle),
      linkedin_url=COALESCE(excluded.linkedin_url, company_profiles.linkedin_url),
      checked_at=excluded.checked_at`).bind(row.companyDomain, row.xHandle, row.linkedinUrl, now));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return statements.length;
}

export type TrackerSnapshotInput = {
  companyDomain: string;
  companyName: string;
  modelVersion: string;
  expected: { status: string } & Record<string, unknown>;
  roles: unknown;
  ghost: { score: number | null } & Record<string, unknown>;
};

export async function persistTrackers(db: D1Database, rows: TrackerSnapshotInput[], now = new Date().toISOString()) {
  await ensureRadarSchema(db);
  const statements = rows.map((row) => db.prepare(`INSERT OR REPLACE INTO tracker_snapshots (
      company_domain, company_name, computed_at, model_version, expected_json, roles_json,
      ghost_json, expected_status, ghost_score) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    row.companyDomain, row.companyName, now, row.modelVersion, JSON.stringify(row.expected),
    JSON.stringify(row.roles), JSON.stringify(row.ghost), row.expected.status, row.ghost.score,
  ));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return statements.length;
}

/** Null for rows that an older method wrote. */
export function readNextRoles(json: string | null | undefined): NextRolesForecast | null {
  try {
    const value = JSON.parse(json || "null") as NextRolesForecast | null;
    return value && typeof value.method === "string" && Array.isArray(value.roles) ? value : null;
  } catch { return null; }
}

/** Keeps the first forecast of each week. A later run cannot change it. */
export async function persistNextRoleForecasts(db: D1Database, rows: FrozenForecast[]) {
  await ensureRadarSchema(db);
  const statements = rows.map((row) => {
    const day = new Date(row.frozenAt);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    return db.prepare(`INSERT OR IGNORE INTO next_role_forecasts (company_domain, frozen_week, frozen_at, model_version, roles_json)
      VALUES (?, ?, ?, ?, ?)`).bind(row.companyDomain, day.toISOString().slice(0, 10), row.frozenAt, row.modelVersion, JSON.stringify(row.roles));
  });
  let stored = 0;
  for (const group of chunks(statements, 50)) stored += (await db.batch(group)).reduce((sum, result) => sum + (result.meta.changes || 0), 0);
  return stored;
}

/** One row a day for each method and check. A second run on the same day replaces it. */
export async function persistNextRoleScores(db: D1Database, rows: ModelScore[], now = new Date().toISOString()) {
  await ensureRadarSchema(db);
  const statements = rows.map((row) => db.prepare(`INSERT OR REPLACE INTO next_role_scores (scored_on, model_version, check_days, score_json)
    VALUES (?, ?, ?, ?)`).bind(now.slice(0, 10), row.modelVersion, row.score.days, JSON.stringify(row.score)));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return statements.length;
}

/** The newest scores of each method, longest check first. */
export async function latestNextRoleScores(db: D1Database): Promise<Array<ModelScore & { scoredOn: string }>> {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT scored_on AS scoredOn, model_version AS modelVersion, score_json AS scoreJson FROM next_role_scores
    WHERE scored_on = (SELECT MAX(scored_on) FROM next_role_scores) ORDER BY check_days DESC, model_version DESC`).all<{ scoredOn: string; modelVersion: string; scoreJson: string }>();
  return rows.results.map(({ scoreJson, ...row }) => ({ ...row, score: JSON.parse(scoreJson) as ForecastScore }));
}

type TrackerRow = {
  company_domain: string; company_name: string; computed_at: string; model_version: string;
  expected_json: string; roles_json: string; ghost_json: string;
};

function postingAge(json: string) {
  const { label, ...rest } = JSON.parse(json) as { label?: string };
  return { ...rest, label: label === "stale-heavy" ? "many long-open or repeated postings" : label };
}

function trackerRow(row: TrackerRow) {
  return {
    company_domain: row.company_domain,
    company_name: row.company_name,
    computed_at: row.computed_at,
    model_version: row.model_version,
    expected: JSON.parse(row.expected_json),
    next_roles: readNextRoles(row.roles_json),
    // A neutral name: the numbers say how old the postings are, not that a company did something wrong.
    posting_age: postingAge(row.ghost_json),
  };
}

export async function readTracker(db: D1Database, companyDomain: string) {
  await ensureRadarSchema(db);
  const row = await db.prepare("SELECT * FROM tracker_snapshots WHERE company_domain=?").bind(companyDomain).first<TrackerRow>();
  return row ? trackerRow(row) : null;
}

export async function listTrackers(db: D1Database, options: { view: "expected" | "posting_age"; limit: number; offset: number }) {
  await ensureRadarSchema(db);
  const sql = options.view === "expected"
    ? `SELECT * FROM tracker_snapshots WHERE expected_status='expected'
       ORDER BY json_extract(expected_json, '$.window.likely'), company_domain LIMIT ? OFFSET ?`
    : `SELECT * FROM tracker_snapshots WHERE ghost_score IS NOT NULL
       ORDER BY ghost_score DESC, company_domain LIMIT ? OFFSET ?`;
  const rows = await db.prepare(sql).bind(options.limit, options.offset).all<TrackerRow>();
  return rows.results.map(trackerRow);
}

/**
 * What X says about hiring and raises in the last POST_DAYS days. A hiring post
 * names its author only when the site shows that post too: the scan in lib/people
 * checked that the author hires for the own company. All other posts that we
 * read stay private. A raise is a fact about a company, so it names no person,
 * and it counts only when the website of the author is the website of that company.
 */
export async function recentXSignals(db: D1Database, options: { companyDomain?: string; limit: number; now?: Date }) {
  await ensureRadarSchema(db);
  const now = options.now || new Date();
  const since = new Date(now.getTime() - POST_DAYS * 86_400_000).toISOString();
  const ours = (domain: string | null) => !options.companyDomain || domain === options.companyDomain;
  const posts = shownStatements(await readStatements(db, POST_DAYS, now), now).filter((row) => !row.personHandle.startsWith("in/") && ours(row.companyDomain));
  const raises = await db.prepare(`SELECT company_domain, company_name, posted_at, confidence FROM x_posts
    WHERE kind='raise' AND company_name IS NOT NULL AND company_domain IS NOT NULL AND posted_at >= ? AND posted_at <= ? ${options.companyDomain ? "AND company_domain=?" : ""}
      AND LOWER(author_handle) NOT IN (SELECT handle FROM people_pool WHERE hidden=1)
    ORDER BY posted_at DESC LIMIT ?`).bind(since, now.toISOString(), ...(options.companyDomain ? [options.companyDomain] : []), options.limit)
    .all<{ company_domain: string | null; company_name: string; posted_at: string; confidence: number }>();
  return [
    ...posts.map((row) => ({
      kind: "hiring", company_name: row.companyName, company_domain: row.companyDomain, posted_at: row.postedAt, roles: row.roles,
      id: row.id, url: row.url, author_handle: row.personHandle,
    })),
    ...raises.results.map((row) => ({ kind: "raise", ...row })),
  ].sort((a, b) => b.posted_at.localeCompare(a.posted_at)).slice(0, options.limit);
}


export async function recordSpend(db: D1Database, runKey: string, rows: Array<{ kind: SpendKind; provider: string; usd: number; units: number }>, now = new Date()) {
  await ensureRadarSchema(db);
  const statements = rows.map((row) => db.prepare(`INSERT OR REPLACE INTO spend_ledger (
      run_key, month, kind, provider, usd_micro, units, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(runKey, monthKey(now), row.kind, row.provider, Math.round(row.usd * 1_000_000), row.units, now.toISOString()));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return statements.length;
}

export async function monthSpend(db: D1Database, now = new Date()) {
  await ensureRadarSchema(db);
  const rows = await db.prepare(`SELECT kind, provider, SUM(usd_micro) AS micro, SUM(units) AS units
    FROM spend_ledger WHERE month=? GROUP BY kind, provider ORDER BY kind, provider`).bind(monthKey(now))
    .all<{ kind: SpendKind; provider: string; micro: number; units: number }>();
  const totals = { llm: 0, treg: 0 } as Record<SpendKind, number>;
  for (const row of rows.results) totals[row.kind] += row.micro / 1_000_000;
  // Eight days for the weekly check and for the alarm on AI models that fail.
  const recent = await db.prepare(`SELECT kind, provider, recorded_at AS at, usd_micro AS micro, units
    FROM spend_ledger WHERE month >= ? AND recorded_at >= ? ORDER BY recorded_at DESC LIMIT 2000`).bind(monthKey(new Date(now.getTime() - 8 * 86_400_000)), new Date(now.getTime() - 8 * 86_400_000).toISOString())
    .all<{ kind: SpendKind; provider: string; at: string; micro: number; units: number }>();
  return { month: monthKey(now), totals, recent: recent.results.map(({ micro, ...row }) => ({ ...row, usd: micro / 1_000_000 })), byProvider: rows.results.map((row) => ({ ...row, usd: row.micro / 1_000_000 })) };
}

// ------------------------------------------------------------- free check

const freeCheckReady = new WeakSet<object>();
async function ensureFreeCheckSchema(db: D1Database) {
  if (freeCheckReady.has(realDatabase(db))) return;
  await db.batch(FREE_CHECK_SCHEMA_STATEMENTS.map((statement) => db.prepare(statement)));
  freeCheckReady.add(realDatabase(db));
}

export type ConfirmationInput = { id: string; confirmStatus: string; confirmedBy: string; confirmedAt: string; evidenceUrl?: string | null };

/**
 * Stamps confirmation on raises that are still unconfirmed and adds the receipt
 * to their evidence. Never overwrites an existing confirm_status, and never
 * touches amount, round or confidence.
 */
export async function persistConfirmations(db: D1Database, rows: ConfirmationInput[]) {
  await ensureRadarSchema(db);
  let stored = 0;
  for (const group of chunks(rows, 50)) {
    const results = await db.batch(group.map((row) => db.prepare(`UPDATE raises SET confirm_status=?, confirmed_by=?, confirmed_at=?,
        evidence_json = CASE WHEN ? IS NULL OR instr(evidence_json, ?) > 0 THEN evidence_json ELSE json_insert(evidence_json, '$[#]', ?) END
      WHERE id=? AND confirm_status IS NULL`)
      .bind(row.confirmStatus, row.confirmedBy, row.confirmedAt, row.evidenceUrl ?? null, row.evidenceUrl ?? "", row.evidenceUrl ?? null, row.id)));
    stored += results.reduce((sum, result) => sum + (result.meta?.changes ?? 0), 0);
  }
  return stored;
}

export async function persistFreeCheckLedger(db: D1Database, runKey: string, day: string, rows: Array<{ method: string; attempts: number; answered: number; blocked: number; errors: number }>) {
  await ensureFreeCheckSchema(db);
  const statements = rows.map((row) => db.prepare(`INSERT OR REPLACE INTO free_check_ledger (run_key, method, day, attempts, answered, blocked, errors)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(runKey, row.method, day, row.attempts, row.answered, row.blocked, row.errors));
  for (const group of chunks(statements, 50)) await db.batch(group);
  return statements.length;
}

/** Last 7 days of attempts per method. */
export async function freeCheckHistory(db: D1Database, now = new Date()) {
  await ensureFreeCheckSchema(db);
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const rows = await db.prepare(`SELECT method, SUM(attempts) AS attempts, SUM(answered) AS answered, SUM(blocked) AS blocked, SUM(errors) AS errors
    FROM free_check_ledger WHERE day >= ? GROUP BY method ORDER BY method`).bind(since).all();
  return rows.results;
}

// ------------------------------------------------------ raise domains -> discovery

export type RaiseDomainInput = {
  raiseId: string;
  companyName: string;
  domain: string;
  websiteUrl: string;
  /** Queue for board discovery (only when the evidence source permits it). */
  queue: boolean;
  note?: string;
};

/**
 * Saves a verified domain on a raise that had none (never overwrites one) and,
 * when `queue` is set, adds the domain to discovery_queue as 'discovered'.
 * The queue insert is idempotent: an existing row for the domain, whatever its
 * status, is left untouched. discovery_queue itself is created by lib/data.ts.
 */
export async function attachRaiseDomains(db: D1Database, rows: RaiseDomainInput[], now = new Date().toISOString()) {
  await ensureRadarSchema(db);
  let raisesUpdated = 0;
  let queued = 0;
  for (const group of chunks(rows, 25)) {
    const statements: D1PreparedStatement[] = [];
    const kinds: Array<"raise" | "queue"> = [];
    for (const row of group) {
      statements.push(db.prepare(`UPDATE raises SET company_domain=?, company_key=?, updated_at=?,
          evidence_json = CASE WHEN instr(evidence_json, ?) > 0 THEN evidence_json ELSE json_insert(evidence_json, '$[#]', ?) END
        WHERE id=? AND company_domain IS NULL`)
        .bind(row.domain, row.domain, now, row.websiteUrl, row.websiteUrl, row.raiseId));
      kinds.push("raise");
      if (!row.queue) continue;
      statements.push(db.prepare(`INSERT INTO discovery_queue (
          id, normalized_domain, company_name, website_url, status, first_discovered_at, review_notes
        ) VALUES (?, ?, ?, ?, 'discovered', ?, ?)
        ON CONFLICT(normalized_domain) DO NOTHING`)
        .bind(discoveryCandidateId(row.domain), row.domain, row.companyName, row.websiteUrl, now,
          (row.note || "Queued from a funding raise; domain verified on the company homepage.").slice(0, 300)));
      kinds.push("queue");
    }
    const results = await db.batch(statements);
    results.forEach((result, index) => {
      const changes = result.meta?.changes ?? 0;
      if (kinds[index] === "raise") raisesUpdated += changes;
      else queued += changes;
    });
  }
  return { raisesUpdated, queued };
}
