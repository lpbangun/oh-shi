-- One-time data fix (23 Dec 2026). Before 1da32e0, discovery gave a same-name
-- company (rivet.dev, mosaic.inc, concourse.ai...) the careers URL of a board
-- that another company (rivet.design, mosaic.so, concourse.co...) tracks. The
-- site then showed that board as theirs with 0 jobs. Point each such company
-- back at its own enabled source, or at its own website.
UPDATE companies SET careers_url = COALESCE(
    (SELECT cs.careers_url FROM company_sources cs
      WHERE cs.company_id = companies.id AND cs.enabled = 1 AND cs.careers_url <> ''
      ORDER BY cs.provider LIMIT 1),
    'https://' || companies.domain || '/')
WHERE companies.careers_url <> ''
  AND NOT EXISTS (SELECT 1 FROM company_sources own
    WHERE own.company_id = companies.id
      AND lower(rtrim(own.careers_url, '/')) = lower(rtrim(companies.careers_url, '/')))
  AND EXISTS (SELECT 1 FROM company_sources other
    WHERE other.company_id <> companies.id
      AND lower(rtrim(other.careers_url, '/')) = lower(rtrim(companies.careers_url, '/')));
