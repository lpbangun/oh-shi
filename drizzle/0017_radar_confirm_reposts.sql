-- Radar: optional Aviato confirmation on raises, LinkedIn "Reposted" flag.
-- Nullable columns only. The app also adds them lazily (ensureRadarSchema).
ALTER TABLE raises ADD COLUMN confirmed_by TEXT;
ALTER TABLE raises ADD COLUMN confirmed_at TEXT;
ALTER TABLE raises ADD COLUMN confirm_status TEXT;
ALTER TABLE linkedin_postings ADD COLUMN reposted INTEGER;
