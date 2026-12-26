-- One-time data fix (26 Dec 2026). Bevado (bevado.com) was linked to the Ashby board of its investor, Pear VC.
-- That board holds the jobs of many Pear companies; only 2 of the jobs are Bevado's own.
-- Turn off the link, close its jobs under Bevado, and point the careers link to Bevado's own page.
UPDATE jobs SET status = 'verified_closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE source_id = 'ashby:pear-vc' AND status = 'verified_open'
  AND company_id IN (SELECT id FROM companies WHERE domain = 'bevado.com');
UPDATE company_sources SET enabled = 0,
  review_notes = 'Wrong company: this is the board of the investor Pear VC, not of bevado.com (26 Dec 2026).'
WHERE id = 'ashby:pear-vc'
  AND company_id IN (SELECT id FROM companies WHERE domain = 'bevado.com');
UPDATE companies SET careers_url = 'https://www.bevado.com/careers'
WHERE domain = 'bevado.com' AND careers_url LIKE '%ashbyhq.com/Pear-VC%';
