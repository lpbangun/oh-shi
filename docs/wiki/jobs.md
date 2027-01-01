# Jobs

## From the employer to you

**How does a job get on the site?**

```mermaid
flowchart LR
  accTitle: How a job gets on the site
  accDescr: A company posts a job on its own board. We read the board and compare it with our last read. A new job goes on the site. A job that is gone starts the close rule.
  post["Company posts a job on its own board"] -->|"we read it"| compare["Compare with our last read"]
  compare -->|"new job"| show["Show it on the site"]
  compare -->|"job is gone"| close["Start the close rule"]
```

If we cannot read the full board, we change nothing and try again later.

Most boards run on hiring software such as Ashby, Greenhouse or Lever. For some companies we read the careers page on their own website. Each job links to the original posting, and you apply there. We show facts and a short summary, not the employer's text.

## How we find a board

1. We get company names from funding news, Wikidata and open lists of public job boards.
2. We look for the company's own website.
3. We look for the job board that belongs to that company. A name match alone is not proof.
4. We read the board one time in full before it goes on the site.

[The board list](../board-list.md) names the open lists and their licences.

## Which companies we take

A company from the open lists must make its own product or run its own platform. We leave out stock-listed companies, parts of larger groups, recruiters, consultancies, clinics, shops and non-profits, as far as free sources show it. A known funding round is good proof, but it is not needed. For a company without one, AI reads the home page and three job posts and answers four fixed questions. If the answers are not clear, the company waits. Some mistakes stay possible.

Code: `lib/board-index.ts`, `lib/decent-company.ts`

## How often we check

| Board | Check |
| --- | --- |
| Raise in the last 120 days, a change in the last 7 days, or found in the last 14 days | about every 8 hours |
| Changed in the last 30 days | about every 12 hours |
| Quiet for more than 30 days | about every 24 hours |
| No change for 90 days, or empty for 30 days | about every 3 days |

Times vary by up to 15%, so that checks do not all start together. After a failed check we try again sooner, and then wait longer after each new failure.

Code: `lib/refresh-schedule.ts`

## When a job closes

**When does a job close?**

```mermaid
stateDiagram-v2
  accTitle: When a job closes
  accDescr: An open job that is missing one time waits. If it is seen again, it stays open. If it is missing again at least 12 hours later, it closes. A closed job that comes back opens again.
  direction LR
  Open: Open
  Waiting: Still shown as open
  Open --> Waiting: missing one time
  Waiting --> Open: seen again
  Waiting --> Closed: missing again, 12 hours later or more
  Closed --> Open: posted again
```

- For a careers page on a company's own website, the two misses are at least 24 hours apart.
- A failed or incomplete read is not a miss.
- If a board with 20 or more jobs loses more than half of them at once, and at least 10, we wait. We close them only after 3 or more reads over 3 days all miss the same jobs.
- If the board itself no longer exists (the provider says the board or account is gone, expired, suspended or unknown), we wait 7 days. When its jobs are closed, the alarm stops naming that board.

Closed jobs stay in the history with their dates.

Code: `lib/canonical-refresh-store.ts`, `lib/ingestion-core.ts`

## Which jobs we keep

Jobs in the United States or Canada, and remote jobs that name no other country.
