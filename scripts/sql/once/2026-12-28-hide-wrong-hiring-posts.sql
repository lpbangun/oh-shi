-- One-time data fix (28 Dec 2026). The first scan that published by itself put 20 new hiring posts on the site.
-- A hand check found 6 that break our rules and 2 that are in doubt. This hides those 8 and changes nothing else.
-- A hidden post stays hidden: later scans do not bring it back.
-- 7542562504149827584  linked to the website of another company with the same name; the company is not in the US or Canada
-- 7542907220489904128  company in India
-- 7541344478612336640  company in India
-- 7541876186386296832  company in India
-- 7541177015782076416  company on the stock market, not a startup
-- 7541542369524031488  no job: a commission for each sale, for anyone anywhere
-- 7541888977021190144  in doubt: any country, no company website found
-- 2137206041448239122  in doubt: a list of whole departments, no country given
UPDATE hiring_statements SET hidden = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id IN (
  '7542562504149827584', '7542907220489904128', '7541344478612336640', '7541876186386296832',
  '7541177015782076416', '7541542369524031488', '7541888977021190144', '2137206041448239122'
);
