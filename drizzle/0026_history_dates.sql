CREATE TABLE IF NOT EXISTS `history_dates` (
  `job_id` text PRIMARY KEY NOT NULL,
  `first_seen_at` text NOT NULL,
  `previous_first_seen_at` text NOT NULL
);
