# Map for coding agents

Read [`AGENTS.md`](../AGENTS.md) first for the rules. This page says where things
are. `evals/agent-map.test.ts` fails when a file named here is gone or a
scheduled job is missing, so keep it up to date in the same change.

## How data flows

```text
sources                 scheduled GitHub Actions        Worker (protected routes)      D1           readers
job boards, raises,  →  scripts/ (find, read, judge) →  app/api/internal/**        →  tables  →   pages, /api/v1, /api/mcp,
news, posts                                             lib/refresh.ts, lib/discovery.ts          exports, llms.txt
```

1. **Find companies.** Directories, raises and the board list put company domains in a queue (`lib/domain-registry.ts`, `lib/discovery.ts`).
2. **Find the job board.** `lib/canonical-source-discovery.ts` in the Worker; for hard cases `lib/sources/registry.ts` in a daily job with a browser.
3. **Read the board.** `lib/refresh.ts` checks each board when it is due (`lib/refresh-schedule.ts`), through one adapter for each provider (`lib/ats-adapters.ts`, `lib/ats-extra.ts`).
4. **Store the difference.** `lib/canonical-refresh-store.ts` opens, updates and closes jobs, and writes `changes`. An incomplete answer never closes a job.
5. **Add facts.** Raises, stage, forecasts and posts: `lib/radar/`, `lib/people/`. Pay, visa and experience are read from the posting text: `lib/pay-range.ts`, `lib/job-requirements.ts`.
6. **Show it.** All readers use the same search: `lib/job-search.ts` (filters and SQL) and `lib/find-jobs.ts` (plain sentences).

The scripts never write to D1. They send results to `app/api/internal/**` with the ingest token, and the Worker checks them again.

## I want to change…

| Change | Files |
| --- | --- |
| Home page | `app/page.tsx` lists the sections; each one is a file in `app/home/`, with its data in `lib/home/` |
| Home page on a phone | The styles set another order of the sections and hide some parts (the order is in `app/home/lookout.css`); tests: `e2e/phone-home.spec.ts`, `e2e/phone-sections.spec.ts` |
| Job row on `/postings` | `app/home/PostingsRows.tsx`, `app/home/postings.css`; data in `lib/home/postings.ts` and `lib/home/postings-shared.ts` |
| New-jobs card on the home page | `app/home/NewJobsPager.tsx`, `app/home/newjobs.css`; data in `lib/home/new-postings.ts`. It is not the same code as `/postings` |
| "What to Look Out For" on the home page (repeated posts and old jobs) | `app/home/LookOut.tsx`, `app/home/LookOutBlocks.tsx`; rules, SQL and notes in `lib/home/look-out-lists.ts`; loader `lib/home/look-out.ts`; who we name, and **the list to take a company out**: `TAKEN_OUT` in `lib/home/own-board.ts`; counting rules in words: `app/how-it-works/page.tsx` |
| Long lists on the home page | The page carries only the first rows (`lib/home/home-lists.ts`). The rest comes from `app/home-lists/[list]/route.ts` when the list is near the screen (`app/home/useFullList.ts`) |
| A link to another page of the site | `app/components/SiteLink.tsx`, never `next/link`: that one asks the server for every page whose link is on the screen |
| The logo | `app/components/Logo.tsx`: glass in the top bar, colour in the footer. The same shapes are in `public/favicon.ico`, `public/favicon.png`, `public/apple-touch-icon.png` and `public/og.jpg` |
| Company, job, raises pages | `app/company/[slug]/page.tsx`, `app/job/[id]/page.tsx`, `app/companies/page.tsx`, `app/raises/page.tsx` |
| Colours and shared styles | `app/globals.css`, then `app/design-a.css`, then `app/looks.css`: the last one wins |
| Plain-sentence search | `lib/find-jobs.ts`, `lib/natural-language-job-search.ts`, `lib/job-query-match.ts`; meaning: `lib/meaning-search.ts`; the paid check that hides jobs that do not fit (website only): `lib/search-check.ts` |
| What Cloudflare stores, and for how long | `lib/edge-cache.ts`; a new page needs its path there |
| Limits for one visitor or agent | `lib/request-limits.ts` |
| Which requests the Worker takes at all (pages only read; no server actions, no file uploads) | `lib/request-methods.ts` |
| What browsers may do with our answers (security headers) | `lib/safe-headers.ts` |
| No link to a personal post as the source of a raise or a funding change | `lib/people/links.ts` |
| The daily stop: how many database rows visitors may read in a day | `lib/daily-stop.ts`; a new main page needs its path there |
| A new job-board provider | `lib/ats-extra.ts` or `lib/ats-adapters.ts`, `lib/types.ts`; read `docs/discovery-sources.md` |
| Raises and funding | `lib/radar/`, started by `scripts/radar/run.ts`; read `docs/radar.md` |
| Website of an Early signals company (second free look) | `lib/radar/signal-site.ts`; runner: `scripts/radar/signal-sites.ts`; test: `evals/signal-site.test.ts` |
| Stage "Bootstrapped" | `lib/bootstrapped.ts`: companies that say it themselves. Never from "no known raise" |
| Quiet raises (label, filter, API and MCP) | One SQL rule: `lib/quiet-raise.ts` |
| Round range of raises (page, API and MCP) | One list of stops: `lib/raise-rounds.ts` |
| Likely roles beside a raise | `lib/likely-roles.ts`; it reuses `lib/radar/next-roles.ts` and `lib/radar/after-raise.ts` |
| Likely next roles by round on the home page and `/raises` | Data: `lib/home/next-by-round.ts` (open jobs included); sentence and "Open now" line: `app/home/NextSentence.tsx`; rule for short job titles and the "Why:" line: `lib/likely-roles.ts`; shown in `app/home/NextRoles.tsx` (inside `app/home/Mosaic.tsx`) and at the top of `app/raises/page.tsx` (`app/raises/NextTop.tsx`) |
| A paid call | `lib/radar/treg.ts` or `lib/radar/llm.ts`; the cost rules in `AGENTS.md` come first |
| Field of a company (sector) | Rules: `normalizeSector` in `lib/types.ts`; the model's choice for the rest: `lib/company-fields.ts`, filled once by `.github/workflows/company-fields.yml` |
| Is a company decent enough for the list | `lib/decent-company.ts`: free rules, then fixed questions for the decision model. used by `board-import.yml` (`scripts/sources/decent-judge.ts`), for companies without a known raise; refused by hand: `data/board-index/not-wanted.txt`; test: `.github/workflows/decent-company-test.yml` on `data/board-index/decent-test.csv` |
| Privacy, terms, removal | `app/privacy/page.tsx`, `app/terms/page.tsx`, `app/removal/page.tsx`. Each sentence on `/privacy` describes the code: change both together. Requests: `lib/people/removals.ts`, `app/api/removal/route.ts`; the daily delete of old personal data: `lib/people/tidy.ts` |
| Pictures of company websites | `lib/home/site-shots.ts`. A site that shows people goes in `SHOWS_PEOPLE` |
| Text and drawings on `/how-it-works` | `app/how-it-works/page.tsx`, `app/how-it-works/Diagrams.tsx`, `lib/home/methods.ts`. Change them when you change a counting rule |
| The wiki (public, plain words) | `docs/wiki/`. Change it with the rule that it describes: jobs, posts, raises, scores, AI steps, MCP tools. See "Change the wiki" below |
| The GitHub logo, or the address of this repository | `lib/open-source.ts` |

### Add a job filter

One rule must work everywhere. Do all of these:

1. `lib/job-search.ts`: read and check the parameter, add the SQL.
2. `lib/intelligence-query.ts`: allow the parameter, or the API answers 400.
3. `lib/find-jobs.ts` and `lib/why-not-full.ts`: close matches that break the filter must say so.
4. `lib/radar/mcp.ts`: the MCP tool `search_jobs`.
5. Descriptions: `app/api/v1/intelligence/route.ts`, `app/llms.txt/route.ts`, `lib/agent-pages.ts`.
6. Tests: `evals/job-requirements.test.ts`, `evals/find-jobs.test.ts`, `e2e/agent-contract.spec.ts`.
7. Check that the live data has the field. A filter on an empty field finds nothing.

Year filters are `my_years` and `max_years` (`lib/job-search.ts`). `my_years` is what the person has (0 to 10) and fits jobs that ask for 2 fewer to that many years, with `my_years=0` giving 0 to 1 year and jobs that ask for 0 years first in signal, newest_match and posted. Jobs that state no years are hidden unless `include_unstated=true`; with `my_years` 0 to 2 a senior title still stays out. `max_years` alone keeps jobs that state no years. The two cannot be sent together. The hidden count is `unstated` in `lib/find-jobs.ts`.

### Add a stored field

1. `db/schema.ts`: the column.
2. `drizzle/`: a new numbered SQL file, only additions. Open pull requests can already use the next number: look there first. Write it by hand; the journal in `drizzle/meta` is not used.
3. `lib/data.ts`: the same column in the bootstrap (`jobProvenanceColumns` for jobs) **and** in the readiness probe. If the probe misses it, live pages fail with "no such column".
4. Name the SQL file in the pull request: the owner's merge into `main` runs it on the live database (`scripts/deploy/apply-sql.mjs`), once, before the new code. It must work with the old code too: the script refuses to drop or rename.

A one-time correction of live data goes in `scripts/sql/once/`; read the README there. It runs at the same merge, so treat it as a write to the live database.

### Add a test

Put `evals/<name>.test.ts` next to the others **and import it in `evals/run.ts`**. Without the import nothing runs it. Many evals read source files as text, so a passing eval does not prove that a page works: use `e2e/` for that.

### Change the wiki

The reader is a person who looks for a job, or an auditor who does not know the project. Rules for each graph (Mermaid, so that GitHub draws it):

1. One question for each graph. Write the question in bold above it.
2. At most 8 boxes and one direction. Left to right for up to 4 steps in a row, else top to bottom. More boxes: make a second graph.
3. The big picture first (`docs/wiki/README.md`), then the details on the other pages.
4. Plain words in the boxes. No file names, table names or tools. Explain each short form in the text.
5. Words on an arrow when it is not clear why it goes there. Each way out of a question has its answer.
6. No own colours: GitHub then draws it for light and dark mode. Words in quotes in each box (`name["Words"]`), so that the test can count the boxes.
7. `accTitle` and `accDescr` in each graph, for people who use a screen reader. The text must also make sense without the graph.

`evals/agent-map.test.ts` checks rules 2, 6 and 7, and that each AI step and each MCP tool is in the wiki.

### Change a schedule

The jobs have no cron line of their own. `DAILY_JOBS` in `scripts/health/start-missed-jobs.mjs` holds each slot and the inputs of a real run, and `WATCHED_WORKFLOWS` in `scripts/health/pipeline-watch.mjs` holds the longest gaps. Change them together, and also the wiki page that names the job. GitHub's own cron stays on `daily-refresh.yml` (it starts the chain again), `pipeline-watch.yml` (an alarm that does not need the chain) and `sources.yml`; an eval stops any other. The news search and the raise lookup share one free search key, so do not start them together. A new schedule takes effect after the merge to `main`.

## Scheduled jobs

`pnpm jobs` shows the state of each one. There is one clock: the refresh chain runs `scripts/health/start-missed-jobs.mjs` all the time. It starts each job about 15 minutes after its slot, and tries a failed one again, three times at most. Most jobs have no cron of their own, because GitHub starts its schedules hours late.

| Workflow | What it does | Off switch (repository variable) |
| --- | --- | --- |
| `daily-refresh.yml` | Finds companies, checks the boards that are due, starts late or failed daily jobs. It starts itself again every 4 hours | `OH_SHI_REFRESH_CHAIN=off` stops the chain |
| `radar.yml` | Raises from SEC filings and news, forecasts, a free check of raises, LinkedIn dates on Monday. The headcount job runs only by hand | `PAID_STEPS_OFF` stops paid steps |
| `funding-stage.yml` | Stage and latest raise of each company | `PAID_STEPS_OFF=funding-stage` |
| `raise-lookup.yml` | From a raise to the website and the job board (every day in the first week after the raise, then every week); then the own boards of companies that have only a Y Combinator page; and twice a day a free second look for the websites of Early signals companies | writes only with `RAISE_LOOKUP_WRITE=on` |
| `headless-detect.yml` | Finds hard job boards with a browser | paid finders only with `SOURCE_PAID=1` |
| `board-list.yml` | The morning check: our list of public job boards, and the startup roles that are new since the day before (`new-jobs.csv`), on branch `board-list-data` | none |
| `board-import.yml` | Adds startups from that list; companies with a new startup role this morning first | runs only with `BOARD_IMPORT_DAILY=on` |
| `people-hiring.yml` | People who say that they are hiring. A scan that searched nothing (AI money used up) is red, so the clock starts it again; after 3 failed runs in a row the alarm fires at once | runs only with `PEOPLE_SCAN=on` |
| `site-shots.yml` | Pictures of company websites, twice a day | none |
| `sources.yml` | Weekly test of the board finders | none |
| `pipeline-watch.yml` | The alarm. Site down or data stopped: one GitHub issue, closed when all is well. Small faults (`small: true` in `WATCHED_WORKFLOWS`, and the list `small`): once a day on the issue "OH SHI daily summary". The run is red only when it could not write these issues. On Monday it also writes the week's money, AI models and early signals on the issue "OH SHI weekly check" | none |

When something looks wrong:

- The site: `/api/v1/pipeline` (last refresh, alarms), `/api/v1/boards` (each board), `/api/v1/coverage` (totals, `deployed_sha`).
- An open issue "OH SHI pipeline is red" is an alarm. A green `pipeline-watch` run can still have one: read its summary.
- A red refresh can still have saved data. Look at its alarms before you say that it did not run.
- The watch reads results, not only run status: it names a provider that gives nothing for 24 h, a board with no good read for 7 days, a stopped Worker timer and a full site.
- If GitHub itself is silent for 9 hours, the Worker's timer sends one email a day (`lib/silence-mail.ts`). The address is the Worker secret `ALARM_MAIL_TO`, set in the Cloudflare dashboard; without it, no email goes out. One test email goes out after the set-up.
- The watch does not see every job: of `radar.yml` it sees only `all-free` and `linkedin`. `pnpm jobs` shows each one.
- Do not run `scripts/health/pipeline-watch.mjs` by hand with a GitHub token: it can open an issue. Set `WATCH_REPORT_ONLY=1`, or use `pnpm jobs`.
- A red `deploy-cloudflare.yml` run: read which step failed. After a failed live check the site is back on the version before, but new SQL files stay applied.
- The alarm says that a removal request waits: read the table `removal_requests` in the live database, or `GET /api/internal/removals` with the ingest token. End it with `POST {id, answer}`. Never put its text in a log, an issue or a pull request.
- Repository variables cannot always be read from a container. If you cannot read a switch, say so.

### The public address

The alarm says that `https://ohshi.work` does not show our site. The Worker, the data and the jobs still work on workers.dev. Compare `deployed_sha` in `/api/v1/coverage` on both addresses, then look in this order:

1. The domain is registered (Dynadot, renewed by hand, ends 28 July 2027) and its name servers are the two of our Cloudflare zone.
2. The Cloudflare zone is active, and `ohshi.work` is a custom domain of the Worker `ohshi`. If not, add it again: Worker, Domains, Add custom domain.
3. `deployed_sha` starts with `72b1feb`: the old host (OpenAI Sites, until 28 December 2026) has the address again. Cloudflare gives such a host priority over our own zone. Do not change our records. Ask the support of the old host to delete the custom hostname `ohshi.work`, and tell Cloudflare that we own the zone. Until it is fixed, set `SITE_URL` in `lib/connect-agent.ts` to the workers.dev address, so that new links work.

These steps need the owner's sign-in.

## Traps

- Test data never holds real people. Invent the names, accounts and posts (`evals/fixtures/llm-bench.json`, `evals/removals.test.ts`).
- `.openai/hosting.json` and `build/sites-vite-plugin.ts` look old, but the build needs them.
- `lib/data.ts` is large (2,000 lines). Search in it; do not read it all. A query over all jobs must not select `description`: the answer is too big for D1.
- `.job-row` rules in `app/globals.css` and `.a-list-row` in `app/design-a.css` belong to the old site. Nothing uses them.
- Cloudflare stores public pages and answers for some minutes, so a data change is not visible at once. `/api/v1/coverage` and `/pipeline` are always new. A deploy starts with an empty store.
- `worker/index.ts` has two parts. The default part is the front door: it sees each request, counts the visitor and removes words that change nothing (`cleanAddress` in `lib/edge-cache.ts`). `Site` is behind the store and makes the answer. Put a limit in the front door, and empty the store only from `Site`.
- A scheduled job that reads a public address sends the ingest token (`scripts/own-job.mjs`), or the visitor limits and the daily stop can hold it.
- The site has two addresses: `ohshi.work` (public) and workers.dev (scheduled jobs, live checks, older agent links). The key of a stored answer has no host name, so one copy serves both. Make each full link with `siteOrigin` in `lib/connect-agent.ts`, never from the address of the request, and never redirect one address to the other in the Worker.
- D1 does one query at a time, and it refuses work when a few seconds of heavy queries come together. Ask "is there one?" with `LIMIT 1`, not with a count.
- A search with a city costs the most: when it finds little, it asks again with one rule less. `matchWordsOnce` in `lib/find-jobs.ts` and the kept list of places in `lib/data.ts` stop it from reading all jobs each time. Measure `meta.rows_read` after a change there.
- `job_words` holds the words of every job, so that a search reads only the jobs with that word. Triggers keep it equal to `jobs` and `companies`; no code writes to it. It gives candidates only: `matchSql` still decides. A new column in the search text (`SEARCH_TEXT` in `lib/job-search.ts`) needs new triggers and a new fill.
- `wrangler d1 export` refuses a database with a search table such as `job_words`. Add `--compatibility sqlite3_cli_only` (that file cannot go back into D1), or use D1 Time Travel.
- D1 limits: 100 bound values in a query, 50 bytes in a `LIKE` pattern.
- The home page keeps a saved copy of its data (`lib/home/saved-copy.ts`). When the shape of that data changes, raise `SHAPE` in that file.
- `lib/radar/next-roles-params.ts` and `lib/search-guide-vectors.json` are made by scripts. Do not edit them by hand.
- Scripts that ran once and are finished: `scripts/import-old-companies.ts`, `scripts/import-old-history.ts`, `scripts/import-old-links.ts`, and the files directly in `scripts/sql/` (not `scripts/sql/once/`).
- In a cloud container, the browser tests use `/opt/pw-browsers/chromium` by themselves. Do not install another browser.
