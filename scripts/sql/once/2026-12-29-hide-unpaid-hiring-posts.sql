-- One-time data fix (29 Dec 2026). A hand check of the 9 new hiring posts of the last scan found 2 with no fixed pay.
-- This hides those 2 and changes nothing else. A hidden post stays hidden: later scans do not bring it back.
-- 7543318594592497665  pay is commission and shares only
-- 7543155258399772672  shares now, pay only after a later raise; the product is not in operation yet
UPDATE hiring_statements SET hidden = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id IN ('7543318594592497665', '7543155258399772672');
