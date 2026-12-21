# OH SHI step 2: interim verdict, 20 Dec 2026 08:45 UTC
Deploy checked: workers.dev only, deployed_sha 6ce33a0 (seen at 07:14 and in every coverage snapshot since). The baseline also used workers.dev only, never ohshi.work.
Evidence: branch `claude/project-thread-6zt3ac`, results/jobs-20261220T084122Z.json (run 2, seed 202612200841, after the 08:16 refresh) and jobs-20261220T071443Z.json (run 1, seed 202612200715).

## b. Jobs real: PASS (with one caveat)
- Run 2: 29 of 30 random open jobs are live at the ATS (96.7%). Run 1: 29 of 30. Both clear the 95% bar.
- The dead job in each run comes from a board that hasn't been verified since 28 Sept. Run 2: Flexport "Manager, Ocean Freight" (greenhouse 8222037, 404). Run 1: Edison Scientific. These boards keep failing, so their jobs never get the 2 clean misses needed to close them, and dead jobs stay "open". 75 open Flexport jobs are in this state.
- Duplicates: 0 by URL and 0 by ATS id across all 1,589 open jobs. 5 groups share a company, title and location (SingleStore x3, Flexport x2 twice, ion, Inversion), but each is a separate ATS requisition, so I don't count them as duplicates.
- Closures: 0 of 20 random closed jobs are still live at the source, so no false closures.
- "Closed after 2 clean misses" can't be shown directly from public data. Indirectly, the failing-board case above means gone postings don't close when their board errors.

## d. Location (run 2, 49 live jobs, judged from the posting's own location fields and text)
- Country: 48 of 49 correct (98%), PASS. The miss is Alpaca "Head of Compliance & MLRO (UAE)" (greenhouse 6292914004). The site shows it as "Remote", but the posting's office is "Remote - EMEA" and it's a UAE regulatory role.
- Remote/hybrid/on-site tag: 38 of 49 are correct, 1 is wrong (Harvey hybrid shown as Remote), and 10 say "See posting" because the ATS gives no work type. Counting only wrong tags: 48 of 49 (98%), PASS. Counting "See posting" as a miss: 38 of 49 (78%), FAIL. This is much better than run 1 at 07:14 (pre-refresh data), where 17 hybrid roles were tagged Remote.

## c. Alarms: NOT TESTABLE by me without a production write
I need one of these:
1. A permanent canary source, listed in /api/v1/coverage, that the builder can point at a broken board on request. Then I'd check that the next scheduled refresh run (the `refresh` check-run on main) goes red.
2. Or a dry-run switch on the refresh run (for example, run with 0 boards) that the builder triggers once, after which I read the check-run conclusion.
Either way someone with write access has to flip it. Logani should decide who.

## a. Refresh healthy: IN PROGRESS (run 1 of 3 succeeded), early warning
- The 08:16 scheduled refresh succeeded. The 7 runs before it, all before the deploy, failed.
- Even so, 51 sources still report "Too many subrequests" as their last error, and their failure counts didn't move during the 08:16 run, so they weren't retried.
- 22 sources with 398 open jobs were last verified more than 4.5h ago. For example, Fivetran (126 jobs), Inversion, SingleStore and Mixpanel were last verified 29.7h ago, and Flexport 83 days ago. That is more than 2h past even the slowest non-dormant check time published in llms.txt (24h).
- The newest data is 0.4h old, which is fine.
- If this persists through runs 2 and 3, a FAILs on "no board more than 2h past its check time".

## a. Refresh healthy: FAIL (verdict 12:40 UTC)
Scheduled `refresh` runs on main (head still 58861e5) after the deploy:
- 08:16: success (check-run 156135190793)
- 10:17: success (156171225329)
- 12:17: failure, "Process completed with exit code 1" (156207803643)

That's 2 in a row, not 3. The sub-checks at 12:25:
- "Too many subrequests": 51 sources → 21 → 0. PASS now.
- Newest data: 0.4h old. PASS.
- Boards more than 2h past their check time: Flexport (75 open jobs), Povio and Riot were last verified about 84 to 87 days ago, so FAIL. Everything else was verified within 4.5h, down from 22 sources and 398 jobs at 08:45.
- 19 sources are still failing:
  - 18 return HTTP 429 (rate limited): 15 YC company pages and 3 Workable boards.
  - Flexport is held by mass_deletion_guard: 44 of 75 jobs disappeared. This matches the dead Flexport jobs found in check b.
- The 12:17 failure probably comes from these. I can't read the Actions log from here, so that's an inference. If it's true, the red run is the alarm working, which counts in favour of c, but it still breaks a.

There's real progress (sources healthy went 49 → 82 of 101), but a needs 3 green runs in a row, with the 429s and the stuck Flexport quarantine resolved.

## d. Update, 21 Dec: Logani ruled that "See posting" counts as a miss
Remote tag on run 2 is 38 of 49 correct (78%), below the 90% bar, so it FAILs. Country is still 48 of 49 (PASS).
Of the 10 "See posting" jobs, the ATS gave no work-type field. Still, the posting text states it for at least 3 of them:
- Fivetran: "full-time position based out of our Denver office".
- Flexport: "#LI-onsite".
- Artifact: on-site facility.
The other 7 (REGENT x3, Ataraxis x2, SingleStore, Harvey) state nothing clear in their location fields.
