/** People who said they are hiring. drizzle/0020_people_hiring.sql, 0021_people_removed.sql, 0032_hiring_post_text.sql, 0031_hiring_review.sql, 0035_hiring_post_place.sql and 0037_hiring_post_contact.sql must contain exactly these statements. */
export const PEOPLE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS people_pool (
  handle TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS hiring_statements (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  person_name TEXT NOT NULL,
  person_handle TEXT NOT NULL,
  person_title TEXT,
  company_name TEXT NOT NULL,
  company_domain TEXT,
  roles_json TEXT NOT NULL DEFAULT '[]',
  unposted_roles_json TEXT NOT NULL DEFAULT '[]',
  contact TEXT CHECK (contact IS NULL OR contact IN ('dm','email','form','comment')),
  posted_at TEXT NOT NULL,
  board_status TEXT NOT NULL CHECK (board_status IN ('posted','unposted','unknown')),
  board_url TEXT,
  board_role_count INTEGER,
  board_checked_at TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS hiring_statements_posted_idx ON hiring_statements(posted_at DESC)`,
  `CREATE TABLE IF NOT EXISTS people_removed (
  handle_hash TEXT PRIMARY KEY,
  removed_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS hiring_post_text (
  statement_id TEXT PRIMARY KEY,
  person_handle TEXT NOT NULL,
  excerpt TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS hiring_post_place (
  statement_id TEXT PRIMARY KEY,
  person_handle TEXT NOT NULL,
  place TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS hiring_post_contact (
  statement_id TEXT PRIMARY KEY,
  person_handle TEXT NOT NULL,
  poster TEXT NOT NULL,
  replies INTEGER
)`,
  `CREATE TABLE IF NOT EXISTS hiring_review (
  statement_id TEXT PRIMARY KEY,
  held_at TEXT NOT NULL
)`,
] as const;
