-- Headless-browser fallback: when a JS-only careers page was last rendered and what it showed.
CREATE TABLE IF NOT EXISTS headless_discovery_attempts (
  domain TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS headless_discovery_checked_idx ON headless_discovery_attempts(checked_at);
