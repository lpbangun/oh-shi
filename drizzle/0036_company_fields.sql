-- The field of a company, chosen once by a decision model from its job postings,
-- for companies whose field our rules do not know ("Other").
-- sector is NULL when the postings do not say what the company makes; it is not asked again.
CREATE TABLE IF NOT EXISTS company_fields (
  company_id TEXT PRIMARY KEY NOT NULL,
  sector TEXT,
  probability REAL,
  model TEXT NOT NULL,
  decided_at TEXT NOT NULL
);
