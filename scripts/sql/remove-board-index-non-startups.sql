-- One-time data fix (23 Dec 2026). Stage 1 of the board-list import kept 10
-- companies that are not startups (eye check): public companies, companies
-- owned by a large company, a builder, architects, schools, a non-profit lender.
-- Stop discovery for them, and turn off their boards if discovery already ran.
UPDATE startup_domains SET review_status = 'rejected'
WHERE canonical_domain IN ('appfolio.com','hingehealth.com','torc.ai','gc.com','netspend.com',
  'sametcorp.com','lpadesignstudios.com','rivermontschools.com','sagealliance.com','communityp.com');
UPDATE discovery_queue SET status = 'rejected', review_notes = 'Not a startup (board-list stage 1 eye check, 23 Dec 2026).'
WHERE normalized_domain IN ('appfolio.com','hingehealth.com','torc.ai','gc.com','netspend.com',
  'sametcorp.com','lpadesignstudios.com','rivermontschools.com','sagealliance.com','communityp.com');
UPDATE company_sources SET enabled = 0, review_notes = 'Not a startup (board-list stage 1 eye check, 23 Dec 2026).'
WHERE company_id IN (SELECT id FROM companies WHERE domain IN ('appfolio.com','hingehealth.com','torc.ai','gc.com','netspend.com',
  'sametcorp.com','lpadesignstudios.com','rivermontschools.com','sagealliance.com','communityp.com'));
