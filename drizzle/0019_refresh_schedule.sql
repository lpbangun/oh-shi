ALTER TABLE `company_sources` ADD `content_hash` text;
--> statement-breakpoint
ALTER TABLE `company_sources` ADD `last_changed_at` text;
--> statement-breakpoint
ALTER TABLE `company_sources` ADD `check_tier` text;
--> statement-breakpoint
ALTER TABLE `company_sources` ADD `next_check_at` text;
--> statement-breakpoint
CREATE INDEX `company_sources_next_check_idx` ON `company_sources` (`enabled`,`next_check_at`);
--> statement-breakpoint
CREATE INDEX `changes_entity_idx` ON `changes` (`entity_id`,`occurred_at`);
--> statement-breakpoint
UPDATE `company_sources` SET `last_changed_at` = (
  SELECT MAX(`changes`.`occurred_at`) FROM `changes`
  JOIN `jobs` ON `jobs`.`id` = `changes`.`entity_id`
  WHERE `jobs`.`source_id` = `company_sources`.`id`
    AND `changes`.`change_type` IN ('job_opened', 'job_closed')
) WHERE `last_changed_at` IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `app_meta` (`key` text PRIMARY KEY NOT NULL, `value` text NOT NULL);
