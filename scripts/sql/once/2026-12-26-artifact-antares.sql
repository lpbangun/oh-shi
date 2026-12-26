-- One-time data fix (24 Dec 2026). Company "Artifact" (artifact.engineer) was linked to
-- the Ashby board "Antares". Every Antares posting describes Antares, an advanced nuclear
-- energy company, not Artifact. Turn off that link, close its jobs under Artifact, and point
-- Artifact's careers link back to its own site. Antares can come back later as its own company.
UPDATE jobs SET status = 'verified_closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE source_id = 'ashby:antares' AND status = 'verified_open'
  AND company_id IN (SELECT id FROM companies WHERE domain = 'artifact.engineer');
UPDATE company_sources SET enabled = 0,
  review_notes = 'Wrong company: board Antares belongs to Antares (nuclear energy), not artifact.engineer (24 Dec 2026).'
WHERE id = 'ashby:antares'
  AND company_id IN (SELECT id FROM companies WHERE domain = 'artifact.engineer');
UPDATE companies SET careers_url = 'https://artifact.engineer/'
WHERE domain = 'artifact.engineer' AND careers_url LIKE '%ashbyhq.com/%ntares%';
