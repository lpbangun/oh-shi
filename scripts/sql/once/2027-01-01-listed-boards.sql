-- One-time data fix (1 Jan 2027). The import of 1 January took three companies that are not startups: Nebius (NASDAQ: NBIS),
-- Recorded Future (owned by Mastercard) and RVO Health (joint venture with UnitedHealth's Optum). About 164 jobs. Read by hand.
UPDATE jobs SET status = 'verified_closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status = 'verified_open' AND source_id IN ('greenhouse:nebius', 'greenhouse:recordedfuture', 'greenhouse:rvohealth');
UPDATE company_sources SET enabled = 0, review_notes = 'Stock-listed or part of a listed group, not a startup (read by hand, 1 Jan 2027).' WHERE id IN ('greenhouse:nebius', 'greenhouse:recordedfuture', 'greenhouse:rvohealth');
UPDATE startup_domains SET review_status = 'rejected' WHERE canonical_domain IN ('nebius.com', 'recordedfuture.com', 'rvohealth.com');
UPDATE discovery_queue SET status = 'rejected', review_notes = 'Stock-listed or part of a listed group, not a startup (read by hand, 1 Jan 2027).' WHERE normalized_domain IN ('nebius.com', 'recordedfuture.com', 'rvohealth.com');
UPDATE companies SET open_job_count = (SELECT COUNT(*) FROM jobs j WHERE j.company_id = companies.id AND j.status = 'verified_open')
WHERE domain IN ('nebius.com', 'recordedfuture.com', 'rvohealth.com');
