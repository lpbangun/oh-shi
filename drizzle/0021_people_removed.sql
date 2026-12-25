-- People who were deleted: a hash of the handle only, so an import or a scan cannot add them again.
CREATE TABLE IF NOT EXISTS people_removed (
  handle_hash TEXT PRIMARY KEY,
  removed_at TEXT NOT NULL
);
