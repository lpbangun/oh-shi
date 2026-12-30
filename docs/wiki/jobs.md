# Jobs

## From the employer to you

```mermaid
flowchart LR
  A["A company posts a job on its own board"] --> B["We read the board"]
  B --> C{"Full answer?"}
  C -- No --> D["Keep the last good result, try again"]
  C -- Yes --> E["Compare with the last read"]
  E --> F["New: open it"]
  E --> G["Changed: update it"]
  E --> H["Gone: start the close rule"]
```

Most boards run on hiring software such as Ashby, Greenhouse or Lever. For some companies we read the careers page on their own website. Each job links to the original posting, and you apply there. We show facts and a short summary, not the employer's text.

## How we find a board

1. We get company names from funding news, Wikidata and open lists of public job boards.
2. We look for the company's own website.
3. We look for the job board that belongs to that company. A name match alone is not proof.
4. We read the board one time in full before it goes on the site.

[The board list](../board-list.md) names the open lists and their licences.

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

```mermaid
stateDiagram-v2
  [*] --> Open: seen on the board
  Open --> Missing: first miss
  Missing --> Open: seen again
  Missing --> Closed: second miss, 12 hours later or more
  Closed --> Open: seen again
```

- For a careers page on a company's own website, the two misses are at least 24 hours apart.
- A failed or incomplete read is not a miss.
- If a board with 20 or more jobs loses more than half of them at once, and at least 10, we wait. We close them only after 3 or more reads over 3 days all miss the same jobs.
- If the board itself no longer exists, we wait 7 days.

Closed jobs stay in the history with their dates.

Code: `lib/canonical-refresh-store.ts`, `lib/ingestion-core.ts`

## Which jobs we keep

Jobs in the United States or Canada, and remote jobs that name no other country.
