# The OH SHI board list

One row per public company job board on Ashby, Greenhouse, Lever, Gem and Rippling: where we
found it, when we last asked it, and what it answered. The files are in
`data/board-index/` (the first full check) and, after each daily run, on the
branch `board-list-data`.

| File | What it holds |
| --- | --- |
| `boards.csv` | Every board, with its sources, status, job counts and dates |
| `changes.csv` | One line for each new board and each board that started or stopped hiring |
| `boards.json` | Only the boards with US or Canada jobs, in the shape that `scripts/sources/import-board-index.ts` reads |
| `new-jobs.csv` | The morning check: jobs with a startup role that were not on the board at the check before; the last 3 days |
| `morning-boards.txt` | Boards with such a job that the site does not follow yet; the import takes them first |
| `seen-jobs.txt` | A short print of each open job, to know tomorrow what is new |
| `guesses.csv` | Startup names that we asked for on Ashby and Greenhouse, and when |
| `summary.json` | The totals of the last run |

A board has one status: `hiring` (it has US or Canada jobs), `abroad` (it has
jobs, but none there), `empty` (no jobs), `gone` (the provider says that it does
not exist) or `unchecked`.

## How it works

1. `scripts/sources/board-list.ts` reads the board names from the sources below
   and from our own live boards.
2. It asks each board that is due, through the public JSON feed of its
   provider. Boards with US or Canada jobs are due each day, other boards each
   week, and boards that do not exist each month.
3. It takes recent raises that no source has a board for. It asks Ashby
   and Greenhouse if a board with the startup's name exists. This finds boards that no other list has. A board with
   the right name can belong to another company, so the import still checks the
   owner.
4. It looks for the company's own website, once for each Greenhouse and Lever
   board with US or Canada jobs. `website_from` tells where it comes
   from: `job_links` (the job links go to the company's own site), `list` (an
   open list gives it), `job_text_exact` (the job text links to a site with exactly
   the company's name), `job_text` (the name fits only in part) or `none`. A `job_text` website can be wrong, so check it
   before use. Ashby gives the website on its own board page, so most Ashby
   rows have none here.
5. A failed request changes nothing. Only a clear answer changes a status, so
   an outage does not look like a closed board.

The list is a file and not a D1 table. A check of all boards costs no database
writes and no money. A board enters the site only through the import step, which
sorts startups from other employers.

## The morning check

`lib/morning-jobs.ts` has the rules, with no AI:

- **New** means that the board did not have the job at its last check and the
  employer did not publish it more than 7 days ago. For a board without an
  earlier check, the job must be at most 26 hours old.
- **Startup role** means that the title names one: software, data and AI,
  product, design, sales (SDR, BDR, account executive), marketing and growth,
  customer success, operations (chief of staff) or recruiting.
- There is no minimum number of jobs. A holiday with few new jobs is a correct
  answer.
- The list says that a job is new on a board. It does not say that the company
  is a startup: the import decides that.

The import adds a company only with proof (`lib/startup-proof.ts`,
`lib/board-index.ts`): our own registry already holds it as a startup, it is on our raise list,
or at least 30% of its job texts say that it has investors or is a startup, or it
uses Ashby or Gem (or an address such as `.ai`) and a quarter of its jobs are
engineering, data or product. Agencies, consultancies and stock-listed companies
are out. A self-funded (bootstrapped) company names no investors, so it has two
other ways in: at least 30% of its job texts say so and a quarter of its jobs are
startup roles, or it is in `data/board-index/self-funded.txt`, a list that is read
by hand. These companies are checked also in a week without a new job.

The third way in is the project owner's definition: the company makes its own
tech product and its team still grows (`lib/own-product.ts`). It needs 3 open
jobs, 2 of them from the last 60 days, a product in 30% of the texts, growth in
20%, and some startup or tech roles. Age does not decide here. Service firms,
trading firms, non-profits, subsidiaries and stock-listed companies are out.
Measured on 298 companies that the rule had not seen (28 Dec 2026): it kept 78,
about 9 of 10 right. It misses about two thirds of the real ones: many job texts
do not say what the company makes.
A company without proof waits as `needs_evidence`.

The site holds at most 35,000 open jobs, and the import adds at most 2,000 jobs a
day. A startup that finds no room today waits in `waiting-boards.txt` and is
checked again in the next run, before the random boards. A company that discovery refused before is read again when the
import sends it again. `checked-boards.txt` on the branch
`board-list-data` names the boards that were checked. Use a new file name in
`board-import.yml` after a change of the rules, so that all boards are read again
(`imported-boards.txt` is the list from before 29 December 2026).

Not used: Workday (0 of 50 random boards were startups), BambooHR,
SmartRecruiters, JazzHR and Breezy (few startups in many small employers),
Personio and Recruitee (few jobs in the US or Canada). Checked on 2026-12-28.

## Sources and credit

We take only board names from these lists, and company names where the list
gives them. Each count and date comes from our own request to the board.

| Source | Licence |
| --- | --- |
| [StoreSignal ATS job boards directory](https://github.com/storesignalhq/ats-job-boards) | CC BY 4.0 |
| [Open ATS Feed](https://github.com/veresk06/open-ats-feed) | Public domain (data) |
| [ats-scrapers by Stapply](https://github.com/kalil0321/ats-scrapers) | MIT |
| [ats-job-hunter](https://github.com/mrvishal2k2/ats-job-hunter) | Apache 2.0 |
| OH SHI's own boards (live site, first site, names we asked for) | This project |

Most of these lists start from the [Common Crawl](https://commoncrawl.org/) URL
index, so they are not independent of each other.

Until 28 December 2026 the job also took startup names from
[yc-oss](https://github.com/yc-oss/api), an unofficial copy of the Y Combinator
directory with no license stated. It does not read that copy any more.

Not used: the company lists of
[job-board-aggregator](https://github.com/Riley-Dorrington/job-board-aggregator).
Their licence is CC BY-NC 4.0 (no commercial use), and we could not pass the
names on under an open licence.

## Limits

- A board tells us that a company has a hiring page. It does not tell us that
  the company is a startup.
- `us_ca_new_7d` uses the date that the board gives. An employer can publish an
  old role again with a new date.
- `status_changed` and `changes.csv` start on 2026-12-23. We cannot know what
  a board did before that day.
