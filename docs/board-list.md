# The OH SHI board list

One row per public company job board on Ashby, Greenhouse and Lever: where we
found it, when we last asked it, and what it answered. The files are in
`data/board-index/` (the first full check) and, after each daily run, on the
branch `board-list-data`.

| File | What it holds |
| --- | --- |
| `boards.csv` | Every board, with its sources, status, job counts and dates |
| `changes.csv` | One line for each new board and each board that started or stopped hiring |
| `boards.json` | Only the boards with US or Canada jobs, in the shape that `scripts/sources/import-board-index.ts` reads |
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
3. It takes startups that no source has a board for: active Y Combinator
   companies and recent raises. It asks Ashby and Greenhouse if a board with the
   startup's name exists. This finds boards that no other list has. A board with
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

## Sources and credit

We take only board names from these lists, and company names where the list
gives them. Each count and date comes from our own request to the board.

| Source | Licence |
| --- | --- |
| [StoreSignal ATS job boards directory](https://github.com/storesignalhq/ats-job-boards) | CC BY 4.0 |
| [Open ATS Feed](https://github.com/veresk06/open-ats-feed) | Public domain (data) |
| [ats-scrapers by Stapply](https://github.com/kalil0321/ats-scrapers) | MIT |
| [ats-job-hunter](https://github.com/mrvishal2k2/ats-job-hunter) | Apache 2.0 |
| [Y Combinator directory by yc-oss](https://github.com/yc-oss/api) | Startup names only, to ask for boards |
| OH SHI's own boards (live site, first site, names we asked for) | This project |

Most of these lists start from the [Common Crawl](https://commoncrawl.org/) URL
index, so they are not independent of each other.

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
