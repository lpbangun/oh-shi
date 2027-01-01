-- Each posted date that we saw for one LinkedIn job number. LinkedIn can give an old job a new date and keep its number.
-- Only adds a table and copies the dates that we have now. It can run again. The app also makes the table (lib/radar/schema-sql.ts).
CREATE TABLE IF NOT EXISTS linkedin_posting_dates (
  job_id TEXT NOT NULL,
  posted_on TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (job_id, posted_on)
);
--> statement-breakpoint
INSERT OR IGNORE INTO linkedin_posting_dates (job_id, posted_on, first_seen_at)
  SELECT job_id, posted_on, last_seen_at FROM linkedin_postings WHERE posted_on IS NOT NULL;
