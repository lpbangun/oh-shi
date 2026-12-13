/** Headless-detection attempts. drizzle/0016_headless_discovery.sql must contain exactly these statements. */
export const HEADLESS_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS headless_discovery_attempts (
  domain TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}'
)`,
  `CREATE INDEX IF NOT EXISTS headless_discovery_checked_idx ON headless_discovery_attempts(checked_at)`,
] as const;
