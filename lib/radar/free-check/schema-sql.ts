/** Free-check reliability ledger. drizzle/0018_free_check.sql must contain exactly these statements. */
export const FREE_CHECK_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS free_check_ledger (
  run_key TEXT NOT NULL,
  method TEXT NOT NULL,
  day TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  answered INTEGER NOT NULL,
  blocked INTEGER NOT NULL,
  errors INTEGER NOT NULL,
  PRIMARY KEY (run_key, method)
)`,
  `CREATE INDEX IF NOT EXISTS free_check_ledger_day_idx ON free_check_ledger(day)`,
] as const;
