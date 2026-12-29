-- One-time data fix (28 Dec 2026). Conduit (getconduit.ai) shows one job, "Fractional recruiters".
-- That is an ad of Dover, the service that hosts Conduit's job page. Close it and turn off that source.
UPDATE jobs SET status = 'verified_closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE status = 'verified_open' AND canonical_url = 'https://www.dover.com/recruiters'
  AND company_id IN (SELECT id FROM companies WHERE domain = 'getconduit.ai');
UPDATE company_sources SET enabled = 0,
  review_notes = 'Read an ad of the hiring service Dover, not a job of the company (28 Dec 2026).'
WHERE provider = 'structured' AND board_id = 'https://jobs.dover.com/conduit?src=app';
UPDATE companies SET open_job_count = (SELECT COUNT(*) FROM jobs j WHERE j.company_id = companies.id AND j.status = 'verified_open')
WHERE domain = 'getconduit.ai';
