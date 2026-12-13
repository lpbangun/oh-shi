-- Free raise-confirmation and headcount checks: per run, per method attempt counts.
CREATE TABLE IF NOT EXISTS free_check_ledger (
  run_key TEXT NOT NULL,
  method TEXT NOT NULL,
  day TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  answered INTEGER NOT NULL,
  blocked INTEGER NOT NULL,
  errors INTEGER NOT NULL,
  PRIMARY KEY (run_key, method)
);
CREATE INDEX IF NOT EXISTS free_check_ledger_day_idx ON free_check_ledger(day);
