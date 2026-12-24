ALTER TABLE `jobs` ADD `posting_kind` text DEFAULT 'role' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `posting_kind_version` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `jobs_search_v2_idx` ON `jobs` (`status`, `published_at`, `id`, `company_id`, `title`, `role_family`, `location`, `remote_status`, `employment_type`, `compensation`, `first_seen_at`, `last_verified_at`, `provider`, `source`, `visa_sponsorship`, `work_eligibility`, `min_years`, `requirements_version`, `posting_kind`);
--> statement-breakpoint
DROP INDEX IF EXISTS `jobs_search_idx`;
