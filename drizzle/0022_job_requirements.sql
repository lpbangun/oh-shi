ALTER TABLE `jobs` ADD `visa_sponsorship` text;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `work_eligibility` text;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `min_years` real;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `requirements_version` integer DEFAULT 0 NOT NULL;
