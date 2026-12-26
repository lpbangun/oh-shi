-- The last check of each raise: did the company's website show open jobs, and when did we look?
-- A raise without a row was not checked yet.
CREATE TABLE IF NOT EXISTS raise_checks (
  raise_id TEXT PRIMARY KEY,
  first_checked_at TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 1,
  outcome TEXT NOT NULL,
  domain TEXT,
  website_url TEXT,
  careers_url TEXT,
  jobs INTEGER NOT NULL DEFAULT 0,
  detail TEXT
);
