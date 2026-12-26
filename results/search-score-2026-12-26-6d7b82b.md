# Live search score after PR 103 (live 6d7b82b, 26 Dec 07:38-07:41 UTC, one MCP call at a time)

40 calls, 0 errors, median 0.9 s, slowest 2.9 s. Set 2 hash matches commit 59ab19a (ba881b31...). Set 2 is now open: sealed2/search-sentences-set2.md.
Score = share of shown top-10 jobs that meet every rule in brackets (my judgment, same rule as 25 Dec).

## Summary
| Set | Shown correct | Mean per sentence | Good (>=0.8) | Bad (<=0.2) |
|---|---|---|---|---|
| Set 2, UNSEEN (new) | 69 / 180 = 0.38 | 0.46 | 4 of 20 | 6 of 20 |
| Set 1, SEEN by the builder | 119 / 182 = 0.65 | 0.76 | 11 of 20 | 4 of 20 |
| Set 1 on 25 Dec (before PR 103) | 86 / 180 = 0.48 | 0.52 | 8 | 7 |

Reading: the fixes help the sentences that the builder saw (+0.24 per sentence). On new sentences the score is about the same as set 1 before the fix. So most of the gain does not carry over to new wishes yet.

## Set 2 (unseen), per sentence
| # | Sentence | Correct / shown | Note |
|---|---|---|---|
| 1 | data engineer at a healthcare startup | 5/10 | |
| 2 | bartender 5 years, into tech sales | 4/10 | VP, Head of SMB, 5-year roles shown |
| 3 | summer internship in product management | 0/10 | read as "product marketing manager"; no PM interns shown |
| 4 | contract designer, remote | 1/5 | |
| 5 | jobs in Pittsburgh | 1/1 | |
| 6 | help people with their money | 0/10 | read as payroll, billing, chief of staff |
| 7 | accountant at a crypto company | 1/10 | honest no match |
| 8 | something in Denver, good with spreadsheets | 3/10 | "something, I am good with spreadsheets" read as a company field |
| 9 | former nurse into health tech product or ops | 5/10 | |
| 10 | part-time customer support | 0/10 | honest no match; data may have none |
| 11 | hardware engineer at a space company | 5/10 | honest no match (jobs older than 30 days) |
| 12 | startup that builds tools for lawyers | 4/10 | Abridge (medical), Doit, Salient shown |
| 13 | new grad electrical engineer | 10/10 | |
| 14 | jobs in Salt Lake City or Boise | 7/9 | "jobs or Boise" read as a company field; Boise dropped |
| 15 | sales role at a developer tools company, remote | 8/10 | |
| 16 | PhD biology, AI drug discovery | 4/10 | |
| 17 | executive assistant in Los Angeles | 2/2 | |
| 18 | growth marketing at a consumer app | 5/10 | "consumer app" dropped |
| 19 | leave consulting, early stage strategy or ops | 4/10 | SecOps, IT ops, SVP shown |
| 20 | quality engineer in manufacturing, Ohio or Michigan | 0/3 | read as "quality engineer OR Ohio"; account executive and counselor shown |

## Set 1 (seen), changes since 25 Dec
Better: 2 climate ops 0 -> 5/10, 5 healthcare CS 3 -> 8/10, 7 seed marketing 3 -> 10/10, 8 edtech 0/1 -> 5/10, 10 internships 1 -> 10/10, 16 writing 1 -> 2/10, 19 dev tools 1 -> 3/10.
Worse: 11 robots ME 5 -> 3/10 (robot companies Pronto and Cosmic gone, Eight Sleep and Mariana in).
Still bad: 9 Boston PM 1/10, 16 writing, 17 fintech counsel 1/5.
Data fault still open: Conveo "Product Manager - London/Antwerp" carry location "New York".

## Patterns in the faults (unseen set)
1. "X or Y" with two places or a title and a place is split wrong (14, 20).
2. A wish without a job title becomes a company field or a wrong title (6, 8).
3. The kind of company is dropped or matched loosely (12, 18, 1).
4. Seniority of a career change is not used (2, 19).
