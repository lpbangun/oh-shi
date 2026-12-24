-- Pictures of company home pages. They live here and not in the repository, so every deploy keeps them.
-- A row without an image is a try that failed; it stops the daily job from trying again too soon.
CREATE TABLE IF NOT EXISTS site_shots (
  domain TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT '',
  image TEXT,
  taken_at TEXT NOT NULL
);
