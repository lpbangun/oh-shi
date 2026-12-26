CREATE TABLE IF NOT EXISTS hiring_post_contact (
  statement_id TEXT PRIMARY KEY,
  person_handle TEXT NOT NULL,
  poster TEXT NOT NULL,
  replies INTEGER
)
