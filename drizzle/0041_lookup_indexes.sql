-- Finds the boards of one company, and the company of one website address, without reading the whole table.
-- Only adds two indexes. It can run again. The same SQL is LOOKUP_INDEXES in lib/data.ts.
CREATE INDEX IF NOT EXISTS companies_domain_idx ON companies(domain);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS company_sources_company_idx ON company_sources(company_id, enabled);
