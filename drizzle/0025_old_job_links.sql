CREATE TABLE IF NOT EXISTS `old_job_links` (
  `old_id` text PRIMARY KEY NOT NULL,
  `provider` text NOT NULL,
  `source_id` text NOT NULL,
  `external_id` text NOT NULL,
  `title` text NOT NULL,
  `company_name` text NOT NULL,
  `company_domain` text NOT NULL,
  `url` text NOT NULL
);
