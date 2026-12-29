-- One-time data fix (29 Dec 2026). A funding change must have a source that names no person.
-- This deletes the 9 funding changes whose only source is a post on X or LinkedIn. The newest is from April 2026.
-- The companies keep their stage and their latest raise. New changes cannot use such a source any more.
DELETE FROM changes WHERE change_type = 'funding_announced' AND (
  source_url LIKE 'https://x.com/%' OR source_url LIKE 'https://twitter.com/%' OR
  source_url LIKE 'https://linkedin.com/%' OR source_url LIKE 'https://www.linkedin.com/%'
);
