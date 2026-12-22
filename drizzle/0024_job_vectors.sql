CREATE TABLE IF NOT EXISTS `job_vectors` (
  `job_id` text PRIMARY KEY NOT NULL,
  `source_key` text NOT NULL,
  `vector` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `ai_free_usage` (
  `day` text PRIMARY KEY NOT NULL,
  `neurons` real NOT NULL
);
