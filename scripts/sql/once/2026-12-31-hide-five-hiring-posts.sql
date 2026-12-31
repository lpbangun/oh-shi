-- One-time data fix (31 Dec 2026). The scan of 31 Dec put 66 new hiring posts on the site. A reading of the new cards
-- (the cards only, not the posts) found 3 that are not paid jobs and 2 that are in doubt. This hides those 5 and changes
-- nothing else. A hidden post stays hidden: later scans do not bring it back. To show one again, set hidden = 0 for its id.
-- 7544191398942535680  a commission sales role, no fixed pay named
-- 7544099855967879168  cold caller and closer, no fixed pay named
-- 7543761674831314944  a search for a co-founder, not a job
-- 7544066473179394048  in doubt: six intern roles in one post
-- 7544069815326605312  in doubt: remote sales rep, kind of pay not clear
UPDATE hiring_statements SET hidden = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id IN ('7544191398942535680', '7544099855967879168', '7543761674831314944', '7544066473179394048', '7544069815326605312');
