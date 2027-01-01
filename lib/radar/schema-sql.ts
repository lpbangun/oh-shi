/** Radar tables. drizzle/0015_radar.sql must contain exactly these statements. */
export const RADAR_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS raises (
  id TEXT PRIMARY KEY,
  company_name TEXT NOT NULL,
  company_domain TEXT,
  company_key TEXT NOT NULL,
  name_key TEXT NOT NULL,
  round_type TEXT NOT NULL,
  round_inferred INTEGER NOT NULL DEFAULT 0,
  amount_usd INTEGER,
  announced_on TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('form_d','news','x','treg_feed')),
  source_url TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  investors_json TEXT NOT NULL DEFAULT '[]',
  industry TEXT,
  region TEXT,
  country TEXT,
  confidence INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS raises_announced_idx ON raises(announced_on DESC)`,
  `CREATE INDEX IF NOT EXISTS raises_company_idx ON raises(company_key, announced_on DESC)`,
  `CREATE INDEX IF NOT EXISTS raises_name_idx ON raises(name_key)`,
  `CREATE TABLE IF NOT EXISTS company_profiles (
  company_domain TEXT PRIMARY KEY,
  x_handle TEXT,
  linkedin_url TEXT,
  checked_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS x_posts (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  company_domain TEXT,
  company_name TEXT,
  posted_at TEXT NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('hiring','raise','other')),
  roles_json TEXT NOT NULL DEFAULT '[]',
  job_links_json TEXT NOT NULL DEFAULT '[]',
  classifier TEXT NOT NULL,
  confidence INTEGER NOT NULL,
  observed_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS x_posts_kind_idx ON x_posts(kind, posted_at DESC)`,
  `CREATE INDEX IF NOT EXISTS x_posts_domain_idx ON x_posts(company_domain, posted_at DESC)`,
  `CREATE TABLE IF NOT EXISTS linkedin_postings (
  job_id TEXT PRIMARY KEY,
  company_domain TEXT NOT NULL,
  company_name TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT NOT NULL,
  posted_on TEXT,
  url TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS linkedin_postings_domain_idx ON linkedin_postings(company_domain, last_seen_at DESC)`,
  `CREATE TABLE IF NOT EXISTS headcount_snapshots (
  company_domain TEXT NOT NULL,
  observed_on TEXT NOT NULL,
  employee_count INTEGER NOT NULL CHECK (employee_count >= 0),
  source TEXT NOT NULL,
  source_url TEXT NOT NULL,
  PRIMARY KEY (company_domain, observed_on, source)
)`,
  `CREATE TABLE IF NOT EXISTS tracker_snapshots (
  company_domain TEXT PRIMARY KEY,
  company_name TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  model_version TEXT NOT NULL,
  expected_json TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  ghost_json TEXT NOT NULL,
  expected_status TEXT NOT NULL,
  ghost_score INTEGER
)`,
  `CREATE INDEX IF NOT EXISTS tracker_expected_idx ON tracker_snapshots(expected_status)`,
  `CREATE INDEX IF NOT EXISTS tracker_ghost_idx ON tracker_snapshots(ghost_score DESC)`,
  `CREATE TABLE IF NOT EXISTS spend_ledger (
  run_key TEXT NOT NULL,
  month TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('llm','treg')),
  provider TEXT NOT NULL,
  usd_micro INTEGER NOT NULL CHECK (usd_micro >= 0),
  units INTEGER NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (run_key, kind, provider)
)`,
  `CREATE INDEX IF NOT EXISTS spend_ledger_month_idx ON spend_ledger(month, kind)`,
];

/** Mirrors drizzle/0029_next_role_scores.sql. */
export const NEXT_ROLE_SCORES_STATEMENT = `CREATE TABLE IF NOT EXISTS next_role_scores (
  scored_on TEXT NOT NULL,
  model_version TEXT NOT NULL,
  check_days INTEGER NOT NULL,
  score_json TEXT NOT NULL,
  PRIMARY KEY (scored_on, model_version, check_days)
)`;

/** drizzle/0023 as changed by 0029: each method has its own forecast in the same week. */
export const NEXT_ROLE_SCHEMA_STATEMENT = `CREATE TABLE IF NOT EXISTS next_role_forecasts (
  company_domain TEXT NOT NULL,
  frozen_week TEXT NOT NULL,
  frozen_at TEXT NOT NULL,
  model_version TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  PRIMARY KEY (company_domain, frozen_week, model_version)
)`;

/** Each posted date that we saw for one LinkedIn job number. drizzle/0042_linkedin_posting_dates.sql has the same statement. */
export const LINKEDIN_DATES_STATEMENT = `CREATE TABLE IF NOT EXISTS linkedin_posting_dates (
  job_id TEXT NOT NULL,
  posted_on TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (job_id, posted_on)
)`;

/**
 * Columns added after 0015 shipped. CREATE TABLE above stays as released, so
 * these run as ALTERs (guarded by a column check) and live in
 * drizzle/0017_radar_confirm_reposts.sql.
 */
export const RADAR_UPGRADE_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  { table: "raises", column: "confirmed_by", ddl: "ALTER TABLE raises ADD COLUMN confirmed_by TEXT" },
  { table: "raises", column: "confirmed_at", ddl: "ALTER TABLE raises ADD COLUMN confirmed_at TEXT" },
  { table: "raises", column: "confirm_status", ddl: "ALTER TABLE raises ADD COLUMN confirm_status TEXT" },
  { table: "linkedin_postings", column: "reposted", ddl: "ALTER TABLE linkedin_postings ADD COLUMN reposted INTEGER" },
];
