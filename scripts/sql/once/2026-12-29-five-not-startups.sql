-- One-time data fix (29 Dec 2026). The board import of this morning took 5 companies that are not startups:
-- Marqeta and monday.com are on the stock market; 66degrees and Tenex (tenex.co) are consultancies;
-- Olly Olly is a marketing agency. Close their jobs and turn off their sources.
UPDATE jobs SET status = 'verified_closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE status = 'verified_open' AND company_id IN (SELECT company_id FROM company_sources
  WHERE (provider = 'ashby' AND board_id IN ('marqeta-inc', 'monday.com', 'tenexlabs', 'olly-olly')) OR (provider = 'greenhouse' AND board_id = '66degrees'));
UPDATE company_sources SET enabled = 0, review_notes = 'Not a startup (read by hand, 29 Dec 2026).'
WHERE (provider = 'ashby' AND board_id IN ('marqeta-inc', 'monday.com', 'tenexlabs', 'olly-olly')) OR (provider = 'greenhouse' AND board_id = '66degrees');
UPDATE companies SET open_job_count = (SELECT COUNT(*) FROM jobs j WHERE j.company_id = companies.id AND j.status = 'verified_open')
WHERE id IN (SELECT company_id FROM company_sources
  WHERE (provider = 'ashby' AND board_id IN ('marqeta-inc', 'monday.com', 'tenexlabs', 'olly-olly')) OR (provider = 'greenhouse' AND board_id = '66degrees'));
UPDATE startup_domains SET review_status = 'rejected'
WHERE canonical_domain IN ('marqeta.com', 'monday.com', '66degrees.com', 'tenex.co', 'ollyolly.com');
UPDATE discovery_queue SET status = 'rejected', review_notes = 'Not a startup (read by hand, 29 Dec 2026).'
WHERE normalized_domain IN ('marqeta.com', 'monday.com', '66degrees.com', 'tenex.co', 'ollyolly.com');
