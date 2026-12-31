-- One-time data fix (30 Dec 2026). The stage "Bootstrapped" for the 18 companies of lib/bootstrapped.ts, which say in
-- their own words that they have no investors. A company with a known stage or raise is not changed.
UPDATE companies SET stage = 'Bootstrapped', funding_mode = 'Bootstrapped'
WHERE lower(trim(stage)) IN ('', 'not published', 'unknown') AND latest_funding_date IS NULL AND domain IN (
  'searchapi.io', 'surgehq.ai', 'tremendous.com', 'tldr.tech', 'easyllama.com', 'liftoffrank.com',
  'almedia.co', 'close.com', 'heliosx.com', 'jobscan.co', 'airapps.com', 'junior.ai',
  'ahrefs.com', 'nextpatient.co', 'idealsvdr.com', 'whippy.ai', 'midjourney.com', 'imagine.art'
);
