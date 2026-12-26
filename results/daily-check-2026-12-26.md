# 24 h check, 26 Dec 2026 03:30 UTC (live 66a0422, main f1f0386)

Source: GitHub check-runs on main f1f0386 and e3fa620, and the public API. One request at a time.

## 1. Most important fault: board checks almost stopped
- Since 25 Dec 12:29 UTC, each refresh checks only 40 boards. Boards by last check time: 640 at 25 Dec 08h, then 40 at 12h, 40 at 16h, 40 at 20h, 40 at 26 Dec 00h.
- 1,308 of 1,422 boards (92%) are more than 2 h past their check time. On 25 Dec 03:00 it was 189 of 1,334.
- The refresh job has been red 4 times in a row (12:29, 16:29, 20:29, 00:30 UTC). Each run shows only "Process completed with exit code 1".
- The last run (00:31 UTC) checked 40 boards: 37 OK, 3 failed. Alarm: gem:agentnoon, gem:allia-health and gem:onesignal returned 503 two times.
- The "chain" job is green (4 h per run), but the board times show that it does not check boards after 25 Dec 08:45.
- Effect for a job seeker: the job list is not rechecked. New jobs and closed jobs at about 1,300 companies are up to 19 h old now, and the age grows by about 4 h each run.

## 2. First scheduled runs after the PR 95 merge (25 Dec 02:47 UTC)
| Job | Plan (UTC) | Ran without help? | Result |
|---|---|---|---|
| board list (update) | 09:10 | yes, 12:37 and 16:32 (3.5 h and 7 h late) | green |
| board import (import) | 12:30 | yes, 16:48 and 18:53 | green. 18:53: "No files were found with the provided path: import.txt". Boards grew 1,334 -> 1,422 (+88), companies added in 1 day: 88. Plan was 300. |
| pipeline watch (watch) | every 6 h at :40 | 2 of 4 ran (06:55, 18:59) | both red. The refresh is red, so red can be correct here. |
| people hiring scan (scan) | 16:20 | yes, 21:22 (5 h late) | RED (exit code 1) |
| raise lookup (lookup) | 10:20 | yes, 17:14 (7 h late) | green |
| site shots (capture) | 05:40, 11:40, 17:40, 23:40 | 3 of 4 (12:33, 22:09, 03:19) | green |
| funding discovery (discover) | 11:20 | yes, 17:48 | green |
| headless detect (detect) | 05:45 | yes, 12:39 | green |
| radar / funding stage (run) | many | 11 runs | 2 red: 08:46 "x: every X search failed"; 19:09 exit 1 ("LLM: 2 replies ran out of tokens", "X: 1 batches fell back to rules") |

## 3. Criterion f, raises (frozen rule: a raise gets a domain and enters discovery within 24 h)
The public raises API has no "first seen" or "domain found" time, so I cannot measure the 24 h time for each raise. I measure the state now.
- All raises of the last 30 days: 349. With a domain: 229 (66%). The domain is a company on the site: 67 (19%). All 67 have open jobs.
- The same raises as in my 22 Dec snapshot (298): with a domain 196 now, 77 on 22 Dec. Big gain.
- Raises with confirmed_at = 25 Dec (the lookup run of 02:49 UTC; I cannot pick out the exact 200 of run 51712137702 from the public data): 118. With a domain 59 (50%). On the site 23 (19%).
- I could not check that the new domains are correct: the container network blocks most company websites. Sample of 15 new domains: 8 are site companies. Not proven: absurd.com for "Absurd", govai.com for "GovAI".
- "Enters discovery" is not visible per raise from outside. I count only "is a site company".
- Grade: f FAIL, but much better. 34% of raises still have no domain, and 81% are not on the site.
- 0-job part of f: 1 sure miss of 65 on 25 Dec (Conduct). Not measured again today.

## 4. Live counts
13,809 open jobs (12,372 on 25 Dec), 1,204 active companies, 1,459 jobs added in 24 h. Live code 66a0422: PR 103 is not live yet.
