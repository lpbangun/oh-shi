-- One-time data fix (30 Dec 2026). The first import with the decent-company check took one company that is on
-- a stock market: Coupang (NYSE: CPNG, 29 jobs of its internal board). Read by hand.
UPDATE jobs SET status = 'verified_closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status = 'verified_open' AND source_id IN ('greenhouse:coupanginternal');
UPDATE company_sources SET enabled = 0, review_notes = 'On a stock market, not a startup (read by hand, 30 Dec 2026).' WHERE id IN ('greenhouse:coupanginternal');
UPDATE startup_domains SET review_status = 'rejected' WHERE canonical_domain IN ('coupanginternal.jobs');
UPDATE discovery_queue SET status = 'rejected', review_notes = 'On a stock market, not a startup (read by hand, 30 Dec 2026).' WHERE normalized_domain IN ('coupanginternal.jobs');
UPDATE companies SET open_job_count = (SELECT COUNT(*) FROM jobs j WHERE j.company_id = companies.id AND j.status = 'verified_open')
WHERE domain IN ('coupanginternal.jobs');
