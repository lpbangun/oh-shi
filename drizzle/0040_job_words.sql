-- An index of the words of every job, so that a search does not read all open jobs to find a word.
-- Only adds: one index, one search table, five triggers that keep it equal to the jobs, and its first content.
-- Made from JOB_WORDS_SQL and JOBS_BY_ID_INDEX in lib/job-search.ts (evals/job-words.test.ts compares them). It can run again.
CREATE INDEX IF NOT EXISTS jobs_by_id_idx ON jobs(id, status, published_at,
  company_id, title, role_family, location, remote_status, employment_type, compensation, first_seen_at,
  last_verified_at, provider, source, visa_sponsorship, work_eligibility, min_years, requirements_version,
  posting_kind);
--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS job_words USING fts5(job_id UNINDEXED, words, tokenize='unicode61');
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS job_words_new_job AFTER INSERT ON jobs BEGIN
  INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid = NEW.rowid; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS job_words_changed_job AFTER UPDATE OF title, company_id, role_family, location, employment_type ON jobs WHEN OLD.title IS NOT NEW.title OR OLD.company_id IS NOT NEW.company_id OR OLD.role_family IS NOT NEW.role_family OR OLD.location IS NOT NEW.location OR OLD.employment_type IS NOT NEW.employment_type BEGIN
  DELETE FROM job_words WHERE rowid = OLD.rowid;
  INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid = NEW.rowid; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS job_words_deleted_job AFTER DELETE ON jobs BEGIN
  DELETE FROM job_words WHERE rowid = OLD.rowid; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS job_words_new_company AFTER INSERT ON companies BEGIN
  DELETE FROM job_words WHERE rowid IN (SELECT rowid FROM jobs WHERE company_id = NEW.id);
  INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.company_id = NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS job_words_changed_company AFTER UPDATE OF name, sector, industry ON companies WHEN OLD.name IS NOT NEW.name OR OLD.sector IS NOT NEW.sector OR OLD.industry IS NOT NEW.industry BEGIN
  DELETE FROM job_words WHERE rowid IN (SELECT rowid FROM jobs WHERE company_id = NEW.id);
  INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.company_id = NEW.id; END;
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 0 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 1 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 2 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 3 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 4 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 5 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 6 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 7 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 8 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
--> statement-breakpoint
INSERT INTO job_words (rowid, job_id, words) SELECT jobs.rowid, jobs.id, jobs.title || ' ' || companies.name || ' ' || jobs.role_family || ' ' ||
  jobs.location || ' ' || jobs.employment_type || ' ' || companies.sector || ' ' || companies.industry
  FROM jobs CROSS JOIN companies ON companies.id = jobs.company_id WHERE jobs.rowid % 10 = 9 AND NOT EXISTS (SELECT 1 FROM job_words WHERE job_words.rowid = jobs.rowid);
