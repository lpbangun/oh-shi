# What runs each day

No person starts the daily work. Programs on GitHub Actions do it, and each run is public: [see the runs](https://github.com/lpbangun/oh-shi/actions).

**Who starts a job, and who sees a failure?**

```mermaid
flowchart LR
  accTitle: The clock and the alarm
  accDescr: The clock starts each job at its time. If a job fails, the clock starts it again, three starts at most. A separate alarm opens a public issue when a job has no good run for too long.
  clock["The clock"] -->|"starts at its time"| job["A daily job"]
  job -->|"works"| site["New data on the site"]
  job -->|"fails"| again["The clock tries again, 3 starts at most"]
  again -->|"no good run for too long"| alarm["The alarm opens a public issue"]
```

- **The clock** looks every 10 minutes if a job must start. It runs on GitHub, together with the refresh. A job starts about 15 minutes after its time in the table.
- **The alarm** looks four times a day. It also has its own timer, so it works when the clock stops. It opens an issue only when the site is down or when data stops, and GitHub then sends one email. It closes its issue when all is well again.
- **Small faults** go in one summary a day, for example a backup AI model that does the work of the first one. A day without a small fault sends nothing.
- **A job board that closes is normal.** The refresh closes its jobs after 7 days. It is a small fault only when that step does not work.
- **No program repairs a job that fails three times.** A person reads the issue and corrects the cause. The clock starts the job again at its next time.

**How do new companies get on the site?**

```mermaid
flowchart LR
  accTitle: How the daily jobs bring in companies
  accDescr: The board list and the raises both give new companies. After we find a company's job board, we check it all day and its open jobs go on the site.
  list["Morning list of public job boards"] -->|"new startups"| queue["Companies to check"]
  raises["New raises"] -->|"website and job board found"| queue
  queue -->|"company has a job board"| refresh["We read its job board all day"]
  refresh -->|"open jobs"| site["The site"]
```

## The timetable

Times are UTC. New York is 5 hours earlier in winter and 4 hours earlier in summer.

| When | What the job does | File |
| --- | --- | --- |
| All day | **Refresh.** Finds companies and checks the job boards that are due. Our server does the same work every 10 minutes, so this is also the backup | `daily-refresh.yml` |
| 00:10, Tuesday to Saturday | **Hiring posts.** Finds people who say that they are hiring. This is Monday to Friday evening in the US. It rests on US federal holidays, and the next scan reads the days in between | `people-hiring.yml` |
| 00:50 | **News search.** Looks for new raises a second time | `radar.yml` |
| 05:40 and 17:40 | **Site pictures.** Takes pictures of company websites | `site-shots.yml` |
| 05:45 | **Difficult job boards.** Opens career pages in a browser when the simple check found no board | `headless-detect.yml` |
| 08:00 | **Board list.** Finds new startup roles on public job boards | `board-list.yml` |
| 09:00 | **Board import.** Adds startups from that list | `board-import.yml` |
| 10:20 and 15:30 | **Raise lookup.** Goes from a raise to the company's website and job board | `raise-lookup.yml` |
| 12:15 | **Raises.** Reads SEC filings and funding news, and updates the forecasts | `radar.yml` |
| 14:30 | **Raise check.** Looks for a second source for a raise | `radar.yml` |
| 14:40 | **Funding stage.** Finds the stage and the last raise of a company | `funding-stage.yml` |
| 00:40, 06:40, 12:40 and 18:40 | **Alarm.** Checks that the other jobs work | `pipeline-watch.yml` |
| Monday 13:30 | **Listing dates.** Looks on a public job site for the listing dates of some jobs, for jobs of companies with no job board that we can read, and for repeated posts of roles in [What to Look Out For](numbers.md#what-to-look-out-for) | `radar.yml` |
| Monday, about 06:17 | **Test of the board finders.** Checks that we can still read each kind of job board | `sources.yml` |

## What happens when a part stops

| What stops | What still works | What waits | Who notices |
| --- | --- | --- | --- |
| One daily job | All other jobs and the site | The new data of that job | The alarm |
| All of GitHub | The site, the checks of the job boards, and the search for boards of companies that wait | New raises, hiring posts, company pictures and new names of companies | After 9 hours, our server sends an email to the owner, once a day |
| The timer of our server | The site and the daily jobs. The refresh on GitHub checks the boards, but more slowly | Nothing, it is only later | The daily summary |
| Our server | Nothing. The site is down | All | The alarm |

## Limits

- A job can run late, or fail for a day. Then the data on the site is older, and nothing closes because of it: see [Jobs](jobs.md).
- The alarm sees most jobs, not each one.

Code: `scripts/health/start-missed-jobs.mjs` (the clock and its times), `scripts/health/pipeline-watch.mjs` (the alarm), `scripts/health/daily-summary.mjs` (small faults), `lib/worker-clock.ts` (the timer of our server), `lib/silence-mail.ts` (the email). More detail: [map for coding agents](../agent-map.md).
