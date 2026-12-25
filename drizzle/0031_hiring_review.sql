-- Statements that a scan found and nobody has read yet. They are not on the site until they are approved.
CREATE TABLE IF NOT EXISTS hiring_review (
  statement_id TEXT PRIMARY KEY,
  held_at TEXT NOT NULL
);
