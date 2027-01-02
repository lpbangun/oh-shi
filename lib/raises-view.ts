/**
 * Read models for the human-facing raise radar pages. Uses the same D1 tables
 * as the radar store and tolerates optional columns (confirm_status) that may
 * not exist yet in older databases.
 */
import { ensureDatabase } from "./data";
import { formatAmount as formatDollarAmount } from "./money";
import { isPublicSource } from "./people/links";
import { commonRolesFit, likelyRoles, type LikelyRoles } from "./likely-roles";
import { QUIET_RAISE } from "./quiet-raise";
import { addOpenJobs, HAS_JOBS, ONLY_A_POST, WRONG_GUESS, type OpenJobs } from "./raise-jobs";
import { LAST_STOP, roundsOf, type RoundRange } from "./raise-rounds";
import type { NextRolesForecast } from "./radar/next-roles";
import { ensureRadarSchema, readNextRoles } from "./radar/store";

export const PAGE_SIZE = 25;

const ALL_ROUNDS = roundsOf({ from: 0, to: LAST_STOP });

/** SQL condition and binds for a round range; a guessed round for a known stage is left out. */
export function roundRangeSql(rounds: string[]): { sql: string; binds: string[] } {
  return { sql: `r.round_type IN (${rounds.map(() => "?").join(",")}) AND NOT ${WRONG_GUESS}`, binds: rounds };
}

export type HiringStatus =
  | { kind: "hiring"; openRoles: number | null }
  | { kind: "expected"; start: string; end: string }
  | { kind: "quiet" }
  | { kind: "unknown" };

export type RaiseView = {
  id: string;
  companyName: string;
  companyDomain: string | null;
  companySlug: string | null;
  roundType: string;
  roundInferred: boolean;
  /** What the company wrote in its SEC filing. */
  industry: string | null;
  amountUsd: number | null;
  announcedOn: string;
  sourceKind: string;
  receiptUrl: string;
  confirmed: boolean;
  hiring: HiringStatus;
  jobs: OpenJobs;
  /** Known only from an SEC filing, with open jobs: lib/quiet-raise.ts. */
  quiet: boolean;
  likely: LikelyRoles | null;
};

type Row = {
  id: string; company_name: string; company_domain: string | null; round_type: string;
  round_inferred: number; amount_usd: number | null; announced_on: string; source_kind: string;
  source_url: string; evidence_json: string; confirm_status?: string | null; confirmed_by?: string | null; industry?: string | null;
  c_slug: string | null; c_open: number | null; t_expected: string | null; t_roles: string | null; quiet: number; wrong_guess: number;
};

const SQL_BASE = `SELECT r.*,
    (SELECT slug FROM companies WHERE domain = r.company_domain LIMIT 1) AS c_slug,
    (SELECT open_job_count FROM companies WHERE domain = r.company_domain LIMIT 1) AS c_open,
    (SELECT expected_json FROM tracker_snapshots WHERE company_domain = r.company_domain) AS t_expected,
    (SELECT roles_json FROM tracker_snapshots WHERE company_domain = r.company_domain) AS t_roles,
    ${QUIET_RAISE} AS quiet,
    ${WRONG_GUESS} AS wrong_guess
  FROM raises r`;

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  try { return value ? (JSON.parse(value) as T) : fallback; } catch { return fallback; }
}

export function hiringStatusFrom(expectedJson: string | null, openRoles: number | null): HiringStatus {
  const expected = parseJson<{ status?: string; window?: { start: string; end: string } | null } | null>(expectedJson, null);
  if (!expected?.status) return { kind: "unknown" };
  if (expected.status === "hiring") return { kind: "hiring", openRoles };
  if (expected.status === "expected" && expected.window) return { kind: "expected", start: expected.window.start, end: expected.window.end };
  if (expected.status === "quiet") return { kind: "quiet" };
  return { kind: "unknown" };
}

function toView(row: Row, now: Date): RaiseView {
  const evidence = [...parseJson<string[]>(row.evidence_json, []), row.source_url].filter(isPublicSource);
  const round = { roundType: row.wrong_guess ? "unknown" : row.round_type, roundInferred: Boolean(row.round_inferred) && !row.wrong_guess };
  return {
    id: row.id,
    companyName: row.company_name,
    companyDomain: row.company_domain,
    companySlug: row.c_slug,
    ...round,
    industry: row.industry ?? null,
    amountUsd: row.amount_usd,
    announcedOn: row.announced_on,
    sourceKind: row.source_kind,
    receiptUrl: evidence[0] || "",
    // The SEC check of a filing finds the same filing again: that is not a second source.
    confirmed: row.confirm_status === "confirmed" && !(row.source_kind === "form_d" && row.confirmed_by === "free:sec"),
    hiring: hiringStatusFrom(row.t_expected, row.c_open),
    jobs: { count: 0, newest: [] },
    quiet: Boolean(row.quiet),
    likely: likelyRoles(readNextRoles(row.t_roles), { ...round, announcedOn: row.announced_on }, now),
  };
}

export async function listRaisesView(db: D1Database, options: {
  days: number; rounds: RoundRange | null; q: string; offset: number; limit?: number; now?: Date; withJobs?: boolean; quiet?: boolean; named?: boolean;
}) {
  await ensureDatabase();
  await ensureRadarSchema(db);
  const limit = options.limit ?? PAGE_SIZE;
  const now = options.now || new Date();
  const since = new Date(now.getTime() - options.days * 86_400_000).toISOString().slice(0, 10);
  const where = ["r.announced_on >= ?", "(r.country IS NULL OR r.country IN ('US','CA'))", `NOT ${ONLY_A_POST}`];
  const binds: Array<string | number> = [since];
  const q = options.q.trim().slice(0, 80).replace(/[\\%_]/g, (char) => `\\${char}`);
  if (q) {
    where.push("(r.company_name LIKE ? ESCAPE '\\' OR r.company_domain LIKE ? ESCAPE '\\')");
    binds.push(`%${q}%`, `%${q}%`);
  }
  if (options.quiet) where.push(QUIET_RAISE);
  else if (options.withJobs) where.push(HAS_JOBS);
  if (options.named) where.push("r.round_inferred = 0");
  const otherFilter = `WHERE ${where.join(" AND ")}`;
  const rangeWhere = [...where];
  const rangeBinds = [...binds];
  if (options.rounds) {
    const range = roundRangeSql(roundsOf(options.rounds));
    rangeWhere.push(range.sql);
    rangeBinds.push(...range.binds);
  }
  const filter = `WHERE ${rangeWhere.join(" AND ")}`;
  const [rows, counts, noRoundCount] = await Promise.all([
    db.prepare(`${SQL_BASE} ${filter}
    ORDER BY r.announced_on DESC, r.company_name, r.id LIMIT ? OFFSET ?`)
    .bind(...rangeBinds, limit + 1, options.offset).all<Row>(),
    db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ${HAS_JOBS} THEN 1 ELSE 0 END) AS with_jobs FROM raises r ${filter}`).bind(...rangeBinds).first<{ total: number; with_jobs: number }>(),
    options.rounds
      ? db.prepare(`SELECT COUNT(*) AS total FROM raises r ${otherFilter} AND (r.round_type NOT IN (${ALL_ROUNDS.map(() => "?").join(",")}) OR ${WRONG_GUESS})`)
        .bind(...binds, ...ALL_ROUNDS).first<{ total: number }>()
      : Promise.resolve(null),
  ]);
  return {
    raises: (await addOpenJobs(db, rows.results.slice(0, limit).map((row) => toView(row, now)).filter((raise) => raise.receiptUrl)))
      .map((raise) => (raise.likely?.kind === "common" && !commonRolesFit(raise.likely.roles, raise) ? { ...raise, likely: null } : raise)),
    hasMore: rows.results.length > limit,
    total: Number(counts?.total || 0), withJobs: Number(counts?.with_jobs || 0),
    noRound: options.rounds ? Number(noRoundCount?.total || 0) : 0,
  };
}

/** Latest raises for the home strip; empty when the radar has no data or tables. */
export async function recentRaisesStrip(db: D1Database, limit = 8) {
  try {
    return (await listRaisesView(db, { days: 30, rounds: null, q: "", offset: 0, limit })).raises;
  } catch {
    return [];
  }
}

export type GhostReceiptView = { metric: string; value: number | string; detail: string; examples?: string[] };
export type CompanyOutlook = {
  raise: RaiseView | null;
  expected: {
    status: string; raiseDate: string | null; window: { start: string; likely: string; end: string } | null;
    basis: string; sampleSize: number; confidence: string;
  } | null;
  nextRoles: NextRolesForecast | null;
  posting: { score: number | null; label: string; openJobs: number; receipts: GhostReceiptView[] } | null;
  computedAt: string | null;
};

export async function getCompanyOutlook(db: D1Database, domain: string): Promise<CompanyOutlook> {
  await ensureDatabase();
  await ensureRadarSchema(db);
  const raises = await db.prepare(`${SQL_BASE} WHERE r.company_domain = ? AND NOT ${ONLY_A_POST} ORDER BY r.announced_on DESC LIMIT 5`)
    .bind(domain).all<Row>();
  const raise = raises.results.map((row) => toView(row, new Date())).find((item) => item.receiptUrl) || null;
  const tracker = await db.prepare("SELECT computed_at, expected_json, roles_json, ghost_json FROM tracker_snapshots WHERE company_domain = ?")
    .bind(domain).first<{ computed_at: string; expected_json: string; roles_json: string; ghost_json: string }>();
  return {
    raise,
    expected: parseJson<CompanyOutlook["expected"]>(tracker?.expected_json, null),
    nextRoles: readNextRoles(tracker?.roles_json),
    posting: parseJson<CompanyOutlook["posting"]>(tracker?.ghost_json, null),
    computedAt: tracker?.computed_at ?? null,
  };
}

export const ROUND_LABELS: Record<string, string> = {
  pre_seed: "Pre-seed", seed: "Seed", series_a: "Series A", series_b: "Series B", series_c: "Series C",
  series_d_plus: "Series D+", growth: "Growth", ipo: "IPO", unknown: "Unknown",
};
export const SOURCE_LABELS: Record<string, string> = {
  form_d: "SEC Form D", news: "News", x: "X post", treg_feed: "Funding feed",
};
export const roundLabel = (value: string) => ROUND_LABELS[value] || value.replaceAll("_", " ");
export const sourceLabel = (value: string) => SOURCE_LABELS[value] || value.replaceAll("_", " ");

export function formatAmount(amountUsd: number | null) {
  if (!amountUsd) return "Undisclosed";
  return formatDollarAmount(amountUsd);
}
