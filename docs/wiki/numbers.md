# Numbers and scores

## How we count

| Word | Meaning |
| --- | --- |
| One job | One posting on a board. The same job in three cities as three postings counts as three |
| Listing age | Days since the publish date on the board. Without a date, days since we first saw the job |
| Long-open job | Listed for more than 90 days |
| Stated pay | Pay that the posting states. We never estimate pay |
| Bootstrapped | The company says in its own words that it has no investors. A company with no raise that we know of is not "bootstrapped": its stage is empty |
| On-site (inferred) | The posting names a place and says nothing about remote work. This is our guess |

A long-open job can have a good reason: a hard search, several openings, or a job that a company always hires for. The age is a fact. The reason is not known to us.

## What to Look Out For

This part of the home page has four numbers. Each number opens the list of its jobs.

| Number | What we count |
| --- | --- |
| Posted more than once | Same company, title, place and job board, two or more posts in 90 days, one of them open now |
| One role in many places | Same company, job board and job title, open now, with posts in 5 or more different places. Each row is one role |
| More than a year old | Open now, first posted more than 365 days ago |
| Older than the date they show | Open now, with a shown date at least 30 days after the first date |

```mermaid
flowchart LR
  accTitle: How a job gets into What to Look Out For
  accDescr: A job counts when its board was read in the last two days, it fits one of four rules, and the board belongs to the company.
  A[Open jobs] --> B{Board read in the last 2 days?}
  B -- no --> X[Not counted]
  B -- yes --> C{Fits one of the four rules?}
  C -- no --> X
  C -- yes --> D{Company's own board, and no recruiter?}
  D -- no --> Y[Not shown, but in the total on How it works]
  D -- yes --> E[In the number and in the list]
```

So the real numbers can be higher. [How it works](https://ohshi.work/how-it-works#counts) gives how many jobs we checked, found and show. A count is not a complaint: it does not tell why a company posted a job again.

Take these counts with a grain of salt. Many posts for one role can mean that the company needs many people for it, that people leave the role frequently, or that the role is hard to fill. A company can also keep jobs posted to look like it grows, for example before it raises money, while its team does not grow. A count cannot tell you which one it is. Posts in many places are a weaker sign than repeats in one place, because each place can be a real opening.

## Scores

Each score is a sum of parts, from 0 to 100. A score is our calculation, not a fact from the company.

| Hiring signal: how active the hiring looks | Most points |
| --- | --- |
| Number of open jobs | 30 |
| Jobs opened minus jobs closed, 90 days | 30 |
| Funding stage and date | 25 |
| How recently we read the board | 15 |

| Evidence confidence: how good our data is | Most points |
| --- | --- |
| Recent checks | 40 |
| We read the company's own board | 30 |
| Complete company record | 20 |
| A second source agrees | 10 |

| Posting health: higher means older postings | Most points |
| --- | --- |
| Share of jobs open more than 90 days | 35 |
| Many openings while the team does not grow | 25 |
| Jobs closed and posted again | 20 |
| Share of jobs open more than 60 days | 10 |
| No new job for a long time | 10 |

Posting health needs at least 3 open jobs. Team size comes from outside data services. It can be late or wrong, and we often have none; then that part counts as zero. In this score, low is good. A high number does not prove that a job is fake, or that the company did something wrong.

Code: `lib/hiring-score.ts`, `lib/radar/trackers.ts`

## The home page on a phone

On a phone, the home page is shorter. Its parts come in this order: search, early signals, new jobs, What to Look Out For, figures, companies. The order comes from the styles, not from the order in the code.

The bar at the top has no running line of latest updates. Its stop button stays. The search, the agent bar and the two rows of company cards fit on the first screen. The agent bar comes before the company rows, and the company cards show no picture.

What to Look Out For stands its four blocks in two columns. It leaves out each block's picture and example job.

The figures stand side by side and scroll sideways, one place at a time. Lists with a row of choices scroll that row sideways instead of wrapping it.

## Forecasts

For companies with an Ashby board, we estimate which types of job come in the next 30 days. We save each forecast before we know the result, and we score it later. In our test of December 2026, at least one of our 3 types was right in 79% of 415 cases. If you always name the 3 most common types, you are right in 76%. So our forecast is only a little better than that. The [How it works page](https://ohshi.work/how-it-works#next-roles) shows the live score.
