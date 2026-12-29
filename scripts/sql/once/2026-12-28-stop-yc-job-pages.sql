-- Stop the use of Y Combinator job pages (their terms do not allow our automated reading).
-- 1. Close the open jobs that we know only from those pages (1,361 on 28 December 2026; 316 of them also stay on the site from the company's own board).
-- 2. Turn those sources off.
-- 3. Point each company's careers link to its own source, or else to its own website.
UPDATE jobs SET status = 'verified_closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE provider = 'yc' AND status = 'verified_open';
UPDATE company_sources SET enabled = 0,
  review_notes = 'Y Combinator job pages are not read any more (owner decision, December 2026).'
WHERE provider = 'yc';
UPDATE companies SET careers_url = COALESCE(
  (SELECT s.careers_url FROM company_sources s WHERE s.company_id = companies.id AND s.provider <> 'yc' AND s.enabled = 1 ORDER BY s.id LIMIT 1),
  'https://' || domain || '/')
WHERE careers_url LIKE 'https://www.ycombinator.com/%';
UPDATE companies SET open_job_count = (SELECT COUNT(*) FROM jobs j WHERE j.company_id = companies.id AND j.status = 'verified_open')
WHERE id IN (SELECT company_id FROM company_sources WHERE provider = 'yc');
