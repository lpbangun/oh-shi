CREATE TABLE IF NOT EXISTS removal_requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('person','company','other')),
  handle TEXT,
  link TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('open','hidden','done','refused')),
  created_at TEXT NOT NULL,
  closed_at TEXT
)
