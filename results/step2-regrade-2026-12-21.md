# OH SHI step 2 regrade on deploy a91b743 (21 Dec 2026)
Checked on workers.dev only, deployed_sha a91b743. Evidence is on branch `claude/project-thread-6zt3ac`:
- results/jobs-20261221T034207Z.json: run 1, seed 202612210342, 03:42, before the refresh.
- results/jobs-20261221T044104Z.json: run 2, seed 202612210441, 04:41, after the 04:19 refresh.

## b. Jobs real: PASS
- Both runs: 30 of 30 random open jobs are live at the ATS.
- 0 duplicates by URL or ATS id across 1,593 open jobs. 4 groups share a company, title and location, but each is a separate requisition.
- 0 of 20 random closed jobs are still live at the source.
- Flexport now shows 31 open jobs, down from 75, but their lastVerifiedAt still reads 28 Sept. I haven't re-checked whether those 31 are live; they weren't in either sample.

## d. Location ("See posting" counts as a miss, per Logani 21 Dec)
- Country:
  - Run 2: 50 of 50 correct. PASS.
  - Run 1: 48 of 50 judgeable. Berry is a YC job page that gives no location. Alpaca "Senior Brokerage Operations Associate (Canada)" is Remote Canada or India, which counts as Canada.
- Remote tag, run 2: **FAIL**.
  - 13 of 50 say "See posting".
  - 27 match the ATS work type.
  - 10 carry a tag where the ATS gives no type. I count those as fine.
  - So at best 37 of 50 (74%), below the 90% bar.
  - Run 1 is similar: 8 "See posting", best case 42 of 50 (84%).
- Of the 13 "See posting" jobs in run 2, 2 state their arrangement in the posting text: Artifact "in-office 5 days/week" and Supabase "remote-first". The other 11 (Harvey x3, REGENT x4, Artifact, Cognition, Flexport, Mixpanel) state nothing in the location text I extracted. If Logani rules that postings which truly don't say shouldn't count, run 2 is 37 of 39 (95%), PASS.

## a. Refresh: in progress
- The 04:19 scheduled refresh succeeded, so that's run 1 of 3. The verdict comes after the 08:18 run.
- 21 sources still fail with HTTP 429: 18 YC pages and 3 Workable boards.
- Newest data is 0.3h old.
- 71 of 83 sources (1,011 open jobs) were last verified 16 to 20h ago. Under the new per-board schedule (8h, 12 to 24h, 7d), that may be on time. But if any of those boards is in the 8h tier, it's already more than 2h late. The public API doesn't say which tier a board is in, so I can't grade "2h past its check time" exactly. Ramp (169 jobs) and Legion (156) are both at 20.4h.
- Riot and Povio are about 85 days stale, and so is Flexport (by its timestamp).

## a. Update 04:45 UTC: using the new /api/v1/boards endpoint (103 boards), checked myself
- Correction: the "71 boards last verified 16 to 20h ago" warning above was wrong. Jobs' lastVerifiedAt doesn't move when a board is unchanged, so I now use each board's lastCheckedAt. The 77 "hot" boards are checked every 7 to 9h, and the newest check was 0.4h ago.
- Confirmed: the 04:20 run checked 4 boards, all OK (absurd, unusual, titan, singlestore).
- Boards more than 2h past nextCheckAt: 0. But that's only true because 21 boards have nextCheckAt pushed out to 26 to 28 Dec and no tier:
  - 18 YC and 2 Workable boards, last checked 20 Dec and returning 429.
  - Flexport: checked at 03:41 today with no error, yet its lastSuccessfulAt is still 28 Sept, and its next check isn't until 26 Dec. Its 31 open jobs stay unverified for another 5 days.
- 2 boards have never been checked: yc:cloudcruise and ashby:unify.
- Grading rule I'll apply at 08:40: a board whose next check sits days away because of a 429 backoff counts as overdue. Otherwise the backoff would hide exactly the failures criterion a is meant to catch. The builder says commit 60e1e71 (not yet deployed) fixes this.

## a. Refresh healthy: PASS on hotfix 94f48d8 (verdict 10:40 UTC 21 Dec)
- Scheduled `refresh` runs since the 04:52 deploy, all green: 06:19 (check-run 156579121206), 08:19 (156633377421), 10:20 (156700479367). The 04:19 run on a91b743 was green too.
- "Too many subrequests": 0 boards.
- Boards more than 2h past their nextCheckAt: 0 of 103. Non-dormant boards whose next check is more than 26h out: 0.
- Never-checked boards: 0. Cloudcruise and unify have now been checked.
- Newest check: 0.3h ago.
- Flexport: lastSuccessfulAt is 04:53 today (it was 28 Sept), it's on the hot tier, and its next check is 14:00.
- Riot and Povio both succeeded at 04:53, are on the quiet tier, and are due 22 Dec 08:2x.
- Residual risk: 7 YC boards still report HTTP 429 as their last error (aren, dataleap, floot, moritz, ohm-2, selfin, willow). They aren't overdue, and the criterion doesn't forbid 429s, so this doesn't fail a.
- Evidence for c: the 10:20 run was green even though 7 boards' last check ended in a 429. So a board that errors does not by itself turn a run red. That's why c still needs the deliberate broken-board test.

## Step 2 scorecard on 94f48d8
- a: PASS
- b: PASS
- c: NOT TESTED (needs a canary or a deliberately broken test board, set up by someone with write access)
- d: country PASS. Remote tag FAIL at 74%, counting "See posting" as a miss. Logani still has to rule on postings that genuinely don't state their arrangement; if those don't count, it's 95%.

## c. Alarms: PASS (graded 20:40 UTC 21 Dec)
- The canary was on from 17:32 to 18:23 UTC.
- The 18:21 refresh run (check-run 157007589982) failed.
- The canary was off for the 20:21 run (check-run 157085492997), and that run succeeded.
- Limit: the public check-run shows only "exit code 1". The API shows no canary. I could not see the cause of the red run myself. The canary cause comes from the builder's report.
- Not tested: a run that checks 0 boards.

## d. Regrade on 0b36fc9 (03:10 UTC 22 Dec)
Evidence: results/jobs-20261222T031057Z.json (seed 202612220310). 82 of 103 boards were checked after the 18:30 deploy.
- Country: PASS. 49 of 49 live jobs are US, remote-US or Canada. Of these, 2 have no location data in the posting (Cozmo AI, Lumari). Nothing in those postings goes against the site.
- Remote tag, 49 live jobs:
  - 27 agree with the ATS work-type field.
  - 16 have no ATS field. For 15 of them, the posting text agrees with the site tag (for example "#LI-Hybrid", "#LI-onsite", "remote from anywhere in the US"). For 1 (Fivetran Sr. Engineering Manager, tagged Remote), the text is not clear.
  - 5 show "On-site (inferred)": Cozmo AI, SingleStore "Sales Talent Community", Flexport "Rotational Development Program", Ataraxis AI and Mixpanel "Senior Security Engineer". These postings do not state the arrangement. I cannot confirm these tags.
  - 1 shows "See posting" (Lumari). This is a miss.
- Result:
  - If an inferred tag that I cannot confirm is a miss: 43 of 49 = 88%. FAIL (the limit is 90%).
  - If an inferred tag that no text contradicts is correct: 48 of 49 = 98%. PASS.
- The decision is for Logani. The question is the same as before: do postings that do not state the arrangement count?
- Other: 30 of 30 jobs are live (b holds). There are 0 duplicates by URL or ATS id.

## Step 2 final grade (05:45 UTC 22 Dec)
Rule from Logani (22 Dec): an "On-site (inferred)" tag counts as correct when nothing in the posting goes against it.
- a. Refresh healthy: PASS. 3 green runs on 94f48d8 (06:19, 08:19, 10:20 on 21 Dec). 0 boards overdue.
- b. Jobs real: PASS. 30 of 30 live in the 22 Dec run, and in each run on 21 Dec. 0 duplicates by URL or ATS id. 0 wrong closures.
- c. Alarms: PASS. The 18:21 run on 21 Dec was red with the canary on. The 20:21 run was green with the canary off. The canary cause is from the builder's report. A run with 0 boards was not tested.
- d. Location: PASS. Country is 49 of 49. Remote tag is 48 of 49 (98%) under the rule. The miss is Lumari ("See posting").
STEP 2: PASS.
