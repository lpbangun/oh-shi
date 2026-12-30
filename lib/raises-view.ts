/**
 * Read models for the human-facing raise radar pages. Uses the same D1 tables
 * as the radar store and tolerates optional columns (confirm_status) that may
 * not exist yet in older databases.
 */
import { ensureDatabase } from "./data";
import { isPublicSource } from "./people/links";
import { addOpenJobs, HAS_JOBS, type OpenJobs } from "./raise-jobs";
import type { NextRolesForecast } from "./radar/next-roles";
import { ensureRadarSchema, readNextRoles } from "./radar/store";

/** Early means Seed and Series A. A pre-seed round is only in the list of all rounds. */
export const EARLY_ROUNDS = ["seed", "series_a"] as const;
export const LATE_ROUNDS = ["series_b", "series_c", "series_d_plus", "growth", "ipo"] as const;
export const PAGE_SIZE = 25;

export type RaiseStage = "all" | "early" | "late";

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
  amountUsd: number | null;
  announcedOn: string;
  sourceKind: string;
  receiptUrl: string;
  confirmed: boolean;
  hiring: HiringStatus;
  jobs: OpenJobs;
};

type Row = {
  id: string; company_name: string; company_domain: string | null; round_type: string;
  round_inferred: number; amount_usd: number | null; announced_on: string; source_kind: string;
  source_url: string; evidence_json: string; confirm_status?: string | null;
  c_slug: string | null; c_open: number | null; t_expected: string | null;
};

const SQL_BASE = `SELECT r.*,
    (SELECT slug FROM companies WHERE domain = r.company_domain LIMIT 1) AS c_slug,
    (SELECT open_job_count FROM companies WHERE domain = r.company_domain LIMIT 1) AS c_open,
    (SELECT expected_json FROM tracker_snapshots WHERE company_domain = r.company_domain) AS t_expected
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

function toView(row: Row): RaiseView {
  const evidence = [...parseJson<string[]>(row.evidence_json, []), row.source_url].filter(isPublicSource);
  return {
    id: row.id,
    companyName: row.company_name,
    companyDomain: row.company_domain,
    companySlug: row.c_slug,
    roundType: row.round_type,
    roundInferred: Boolean(row.round_inferred),
    amountUsd: row.amount_usd,
    announcedOn: row.announced_on,
    sourceKind: row.source_kind,
    receiptUrl: evidence[0] || "",
    confirmed: row.confirm_status === "confirmed",
    hiring: hiringStatusFrom(row.t_expected, row.c_open),
    jobs: { count: 0, newest: [] },
  };
}

export async function listRaisesView(db: D1Database, options: {
  days: number; stage: RaiseStage; q: string; offset: number; limit?: number; now?: Date; withJobs?: boolean;
}) {
  await ensureDatabase();
  await ensureRadarSchema(db);
  const limit = options.limit ?? PAGE_SIZE;
  const since = new Date((options.now || new Date()).getTime() - options.days * 86_400_000).toISOString().slice(0, 10);
  const where = ["r.announced_on >= ?", "(r.country IS NULL OR r.country IN ('US','CA'))"];
  const binds: Array<string | number> = [since];
  if (options.stage !== "all") {
    const rounds = options.stage === "early" ? EARLY_ROUNDS : LATE_ROUNDS;
    where.push(`r.round_type IN (${rounds.map(() => "?").join(",")})`);
    binds.push(...rounds);
  }
  const q = options.q.trim().slice(0, 80).replace(/[\\%_]/g, (char) => `\\${char}`);
  if (q) {
    where.push("(r.company_name LIKE ? ESCAPE '\\' OR r.company_domain LIKE ? ESCAPE '\\')");
    binds.push(`%${q}%`, `%${q}%`);
  }
  if (options.withJobs) where.push(HAS_JOBS);
  const filter = `WHERE ${where.join(" AND ")}`;
  const [rows, counts] = await Promise.all([
    db.prepare(`${SQL_BASE} ${filter}
    ORDER BY r.announced_on DESC, r.company_name, r.id LIMIT ? OFFSET ?`)
    .bind(...binds, limit + 1, options.offset).all<Row>(),
    db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ${HAS_JOBS} THEN 1 ELSE 0 END) AS with_jobs FROM raises r ${filter}`).bind(...binds).first<{ total: number; with_jobs: number }>(),
  ]);
  return {
    raises: await addOpenJobs(db, rows.results.slice(0, limit).map(toView).filter((raise) => raise.receiptUrl)), hasMore: rows.results.length > limit,
    total: Number(counts?.total || 0), withJobs: Number(counts?.with_jobs || 0),
  };
}

/** Latest raises for the home strip; empty when the radar has no data or tables. */
export async function recentRaisesStrip(db: D1Database, limit = 8) {
  try {
    return (await listRaisesView(db, { days: 30, stage: "all", q: "", offset: 0, limit })).raises;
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
  const raises = await db.prepare(`${SQL_BASE} WHERE r.company_domain = ? ORDER BY r.announced_on DESC LIMIT 5`)
    .bind(domain).all<Row>();
  const raise = raises.results.map(toView).find((item) => item.receiptUrl) || null;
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
  // The limits are where rounding reaches the next unit: $999,999 is "$1M", not "$1000K".
  return amountUsd >= 999.95e6 ? `$${+(amountUsd / 1e9).toFixed(2)}B`
    : amountUsd >= 999.5e3 ? `$${+(amountUsd / 1e6).toFixed(1)}M`
    : `$${Math.round(amountUsd / 1e3)}K`;
}

export function hiringStatusText(status: HiringStatus) {
  switch (status.kind) {
    case "hiring": return status.openRoles ? `Hiring now, ${status.openRoles} open role${status.openRoles === 1 ? "" : "s"}` : "Hiring now";
    case "expected": return `Likely posts between ${status.start} and ${status.end}`;
    case "quiet": return "Quiet";
    default: return "No job board found yet";
  }
}
