-- One-time data step (25 Dec 2026). The 7 dormant boards (Conduct and six
-- more) were last read on 20 Dec; one of them hid 14 live US jobs. Make them
-- due now, so the next refresh reads them again. After that the new 3-day
-- dormant check applies. Changes only the check time.
UPDATE company_sources SET next_check_at = NULL WHERE enabled = 1 AND check_tier = 'dormant';
