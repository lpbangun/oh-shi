# Raise radar backend

The radar turns raises into hiring answers: who just raised, whether they are
hiring, when they probably will, which roles, and whether their open roles look
live.

```text
raise in → company resolved → board found → postings verified → signals attached → trackers derived → API + MCP
```

## Jobs and schedule

All jobs run from `.github/workflows/radar.yml` (free on this public repo) via
`scripts/radar/run.ts`. The same script runs on any Node 22 box, such as a VPS
with cron.

| Job | What it does | Schedule (UTC) | Paid calls |
| --- | --- | --- | --- |
| `profiles` | Reads company homepages for X and LinkedIn links | daily 12:15 (`all-free`) | none |
| `form-d` | SEC EDGAR daily index → Form D XML → US/CA raises | daily 12:15 | none |
| `news` | 7 free funding RSS feeds (below) → rules prefilter → LLM → second check → raises | daily 12:15 | LLM on prefiltered headlines only, capped per run. Optional Aviato confirm (off) |
| `trackers` | Expected window, next roles, ghost score; freezes and scores the next-role forecasts | daily 12:15 | none |
| `free-check` | Free raise confirmation (SEC Form D, Google News, company site) and public LinkedIn headcount, with a reliability ledger | daily 14:30 | none; paid Aviato / Blitz per item only if their switches are on (see "Free checks first") |
| `x` | Keyword sweeps + company-account batches on X | every 2 days 13:00 | getxapi $0.00033/page |
| `linkedin` | LinkedIn cards for companies with no board | Mondays 13:30 | crawl4ai $0.00045/call with rows |
| `headcount` | Exact LinkedIn employee count for companies with openings | 5th of month 13:45, after the free check has had its turn | ScrapeCreators $0.00188/call (default), or Blitz $0.001/hit with `HEADCOUNT_PROVIDER=blitz` |

Expected monthly spend at today's coverage: Treg well under $1, LLM about $1
to $2. With both optional switches on, add up to about $3 for Aviato (10 calls a day, in practice far fewer because each company is checked once) and subtract about $0.05 from headcount (Blitz). Hard caps: `PAID_MONTHLY_CAP_USD` (default 10)
for all paid calls together, and under it `TREG_MONTHLY_CAP_USD` (default 2),
`LLM_MONTHLY_BUDGET_USD` (default 8) and one cap per Treg endpoint (`TREG_STEPS`
in `lib/radar/treg.ts`). Spend is saved during the run, so a cancelled run counts too. Every run starts from the stored
month-to-date spend and stops calling once a cap is reached. If spend cannot be
read, paid calls are skipped for that run.

## Configuration

Set these in GitHub under Settings → Secrets and variables → Actions. Never
commit them or paste them into chat.

| Name | Kind | Purpose |
| --- | --- | --- |
| `OH_SHI_BASE_URL` | variable | Already used by the refresh workflows |
| `OH_SHI_INGEST_TOKEN` | secret | Already used; authorizes `/api/internal/radar/*` |
| `TREG_TOKEN` | secret | Scoped Treg org token (`treg org agent-new ohshi-radar`) |
| `PAID_MONTHLY_CAP_USD` | variable | Optional, default 10. One cap shared by all paid data and AI calls; `0` stops them all. Hosting is not in it |
| `PAID_STEPS_OFF` | variable | Optional comma list of steps to stop: `x-search`, `linkedin-jobs`, `linkedin-company` (headcount and HQ lookup), `aviato`, `blitz-headcount`, `llm`, `funding-stage` |
| `LINKEDIN_DATES` | variable | `off` stops the weekly LinkedIn search for Ashby companies (listing dates: "first listed" and "shown as new"). Default on, up to `LINKEDIN_DATES_PER_RUN` (15) companies a week, about $0.03 a month, inside the `linkedin-jobs` cap of $0.45 |
| `TREG_MONTHLY_CAP_USD` | variable | Optional, default 2; `0` stops Treg |
| `LLM_API_KEY` | secret | An OpenRouter key (`sk-or-…`) needs nothing else: it defaults to OpenRouter and `deepseek/deepseek-v4.1-flash-1017`, cheapest provider first. A DeepSeek key defaults to `deepseek-flash`. Any OpenAI-compatible key works with `LLM_BASE_URL` |
| `LLM_BASE_URL` | variable | Optional. Inferred from the key (OpenRouter or DeepSeek). OpenCode Zen or Command Code provider API also work |
| `LLM_MODEL_FAST` / `LLM_MODEL_SMART` | variable | Optional. Default `deepseek/deepseek-v4.1-flash-1017` on OpenRouter, `deepseek-flash` on DeepSeek |
| `LLM_REASONING_EFFORT` | variable | Optional. `max` by default on OpenRouter (none/minimal/low/medium/high/xhigh/max). Reasoning tokens are billed as output |
| `LLM_MONTHLY_BUDGET_USD` | variable | Optional, default 8 |
| `LLM_MODEL_BACKUPS` | variable | Optional. Models with commas between them, asked in this order when the first one fails; `none` turns them off. The default on OpenRouter is the two DeepSeek V4.1 Flash versions |
| `AVIATO_CONFIRM` | variable | Optional, **off** unless `on`. `free-check` then confirms raises that the free sources could not answer with `aviato.companies.funding_rounds` ($0.01 per success) |
| `AVIATO_MAX_PER_RUN` | variable | Optional, default 10 Aviato calls per run |
| `HEADCOUNT_PROVIDER` | variable | Optional, `scrapecreators` (default) or `blitz` (`blitzapi.companies.enrich`, $0.001 per hit) |
| `RADAR_NEWS_FEEDS` | variable | Optional comma-separated RSS URLs that replace the default feed list |
| `RADAR_NEWS_MAX_LLM` | variable | Optional, default 120 LLM headline calls per news run. Past it, headlines get rules only |
| `SEC_USER_AGENT` | variable | Required for `form-d`. Not an account or key: a plain string naming the app and a contact email you read, e.g. `OH SHI radar you@example.com`. SEC uses it to contact you instead of blocking you |

As a second backstop, set a daily cap for the `ohshi_radar` customer in Treg
(`PUT /orgs/<org>/budgets/customer/ohshi_radar` with `daily_cap_micro`).

Without `LLM_API_KEY` every LLM step falls back to rules. Without `TREG_TOKEN`
the paid jobs fail fast and the free jobs keep running.

## Raise discovery and confirmation

Discovery is free. Paid Aviato only confirms; it never finds raises and never holds one back.

**Free feeds** (`NEWS_FEEDS` in `lib/radar/news.ts`): TechCrunch venture, Crunchbase News, GlobeNewswire funding rounds, PR Newswire venture capital, BetaKit (Canada), FinSMEs, AlleyWatch (NYC daily funding report). Form D and X keyword sweeps run alongside. The two press-release URLs were written without network access: check them with a `probe` run.

Per headline: story dedupe across feeds, then a **rules prefilter** (the headline must say raise, funding, Series, seed, round, closes and carry an amount or a round word), then the LLM (`news_raise_v3`), then the strict second check in `verify.ts`, then the US/Canada filter and `mergeRaises` de-duplication. CAD amounts (`C$`, `CAD`) are converted at 0.72. LLM headline calls are capped per run (`RADAR_NEWS_MAX_LLM`); extra headlines use rules only and the report warns.

Feeds fail one at a time. A broken or empty feed is a warning on the run page (and a row in its per-feed table); the run goes red only when every news feed fails.

**Aviato confirm** (`AVIATO_CONFIRM=on`, `lib/radar/aviato.ts`): only the `free-check` job calls it, and only for a raise that the free sources could not answer. The jobs that find raises do not pay for a check. Outcomes, stored on the raise (`confirm_status`, `confirmed_by`, `confirmed_at`) and returned by `/api/v1/raises` and `listRecentRaises`:

- `confirmed`: an Aviato round within 45 days of the announcement with the same stage (ours known, not inferred) or an amount within 25%. Unknown or inferred rounds and missing amounts are filled from Aviato.
- `conflicting`: a round in the window that matches neither. The run report lists the difference; our amount and round stay as they are.
- `not_found`: no round in the window. Aviato lags the news, so the raise stays as is. The attempt is stored so it is not paid for again.

Spend goes through the same Treg ledger and `TREG_MONTHLY_CAP_USD`, so confirmation stops when the cap is reached. Its own cap is $1 a month.

## People who say they are hiring

The signals column of the home page, beside today's jobs, names people who said in a public post that they are hiring. It shows the last 14 days and puts roles that are not on the company's own job board first. Each card says "Not on the job board", "Also listed" (with a link to the posting) or "Not checked".

- `scripts/radar/people.ts scan` uses only free Treg searches (about 32 an hour and 200 a day, shared by every free Treg tool; they start again at 00:00 UTC, so the scan runs at 00:10). LinkedIn: 15 fixed searches with a filter on the author's industry or title, newest posts first, page by page back to the last complete scan (a week at most); then up to 6 searches for new posts of people in `people_pool` and 10 for staff of companies on our list, 10 people or companies in each search and another part each day. X: the people in `people_pool`, one third of them a day, a week back, and 12 broad searches for founders who are not in the pool; A person on X or LinkedIn whose post passes every check joins the pool, also when the company is not on our list. `--max-calls` limits a run and `--dry-run` writes nothing. A pull request test makes 1 LinkedIn search, or all fixed ones without AI when no money is left. `PEOPLE_X_SEARCH: paid` in the workflow uses the X search that costs $0.00033; it needs the owner's yes.
- The model labels each candidate post inside the shared monthly budget cap.
- A role is "unposted" only when a complete board was read and the role is absent. The board must be linked by the person or by the company's own site, because board names collide between companies. A site found by name alone, in our own company list or with a free web search counts only when the AI confirms that the post and the site are about the same company. A board found by name must name that site. With no job system, the careers page is read in a browser: it gives "unposted" only when it lists all of its openings itself. A board that could not be read gives "unknown", and the page makes no claim.
- `import-pool <csv>` and `import-statements <json>` load reviewed files. `hide <handle>` takes a person off the page and keeps the records. `delete <handle>` deletes the person, all their statements and their X signals; only a SHA-256 hash of the handle stays, so later imports and scans refuse it. Delete the person from the import files too. Cloudflare can keep deleted rows in its database recovery history for up to 30 days. Keep the files with names out of this public repository.
- `.github/workflows/people-hiring.yml` runs daily only when the repository variable `PEOPLE_SCAN` is `on` and the file is on the default branch. A manual run is a dry run by default. It reads X and LinkedIn from Monday to Friday, in the evening (US time); the Monday scan covers the weekend. The X step of `radar.yml` rests on Saturday and Sunday too. DeepSeek reads the posts, a second reading (`checkBeforePublish`) looks for its mistakes, then `whyLeftOut` keeps only contacts that help: a founder or the manager of the role who wrote about it in their own words, or a role that no board shows. "We have many openings" counts when the board has open roles or the post asks for messages. A post with more than 30 replies that asks for no message is left out. Before the job board is read, `findCompanySite` finds the company's website and the AI reads its homepage (`readSiteFacts`): is it the company of the post, in which country, and is it on a stock market. `wrongCompany` then leaves out companies outside the US and Canada (unless the post names a place there), listed companies, and posts open to any country from a company whose country we do not know. An unknown country alone does not remove a post. A post that says the work has no fixed pay now (commission only, shares only, or pay after a later raise) is left out too. Recruiters, shares, bare job links, people with many job posts and posts with no clear role are left out, and the run report counts each reason. The newest post comes first; `contactValue` only chooses between posts of one person or company. We have no data on real answers, so the site shows only facts such as "Asks for messages". What passes goes on the site with no person in between, because `PEOPLE_PUBLISH` is `x,linkedin` by default. The job fails, and the alarm names it, when searches or the AI fail, or when a network has no new post for 3 days (LinkedIn) or 5 days (X). US federal holidays, slow seasons and Saturdays do not count for that last rule (`lib/people/season.ts`). The repository variable with the value `none` stores what passes but keeps it hidden, and the first scan after it is removed publishes it.
- We never store the words of a post. The card shows facts in our own words, and "See the post" opens the official view of X or LinkedIn after a click.
- After 14 days the person is taken out of each stored post (name, handle, title, link, post id). The company, roles and date stay. The daily scan and the X import do this.
- Tables: `people_pool` and `hiring_statements` (`drizzle/0020_people_hiring.sql`), and `people_removed` (`drizzle/0021_people_removed.sql`).
- With too few fresh statements, companies with a recent raise and open jobs fill the space. Older posts never do.

## From a raise to open roles

`scripts/radar/raise-lookup.ts` (workflow `raise-lookup.yml`, daily at 10:20 UTC) checks raises in the US and Canada, or with no stated country. It checks every raise of the last 30 days once a day, whatever the round, and then older raises (Seed and Series A first, no pre-seed). A website that an earlier run proved needs no new search. It is free: SEC filings, TinyFish search with our own key, the companies' own pages and public job feeds. It uses no AI.

1. **Website** (`lib/radar/company-site.ts`). A name match is not proof. The site must name the company, and a fact from the raise must agree with it: the funding story links the site, the Form D phone or a named person is on it, the site reports the round, or two weaker facts agree (place, business, unusual name). Two equal candidates give no answer.
2. **Job board or careers page.** The free finders in `lib/sources` look for a known job system. If there is none, `lib/careers-page-roles.ts` reads the roles on the plain careers page. A role needs a title and its own apply link.
3. **Send.** `RAISE_LOOKUP_WRITE=on` (repository variable, off by default) sends the website to `raise-domains` and the board or page to `headless-results`. The Worker reads the board or page again before it publishes. A role from a plain page needs a stated US or Canada place and a description.

The run never replaces a website that a raise already has. It prints a `CHECK` line when the proof points to a different site. A raise older than 30 days is read again after 14 days, five times at most.

**The saved check.** The table `raise_checks` (`drizzle/0034_raise_checks.sql`, `lib/radar/raise-checks.ts`) holds one row a raise: the result, the time and the number of tries. The first write makes the table. `/api/v1/raises` gives it as `check: { checked_at, outcome }`. For a company on the site, `check` is the last read of its job board. `check: null` means "not checked yet"; `no_open_jobs` means that we read the careers page and it lists no job. The other results are in `CHECK_OUTCOMES`. The run prints how many raises of the last 30 days have a check from the last 24 hours. Below 80% it is red. Deploy the Worker before the runner code reaches `main`: the runner reads this table through the Worker.

**Companies that have only a Y Combinator page.** The second job of `raise-lookup.yml` (`--companies`) looks for the own board or careers page of each company on the site whose only source is its Y Combinator page, 150 a day, each one every 14 days. The result is in `raise_checks` with the key `company:<domain>`. `lib/not-read-hosts.ts` stops every request of the lookup to Y Combinator: plain requests, redirects and the browser. The site itself does not read these pages any more either (`ycPagesAreRead` in `lib/yc-jobs.ts`); a source with provider `yc` is always off.

`raise-lookup-measure.yml` runs the same code on saved samples (`data/raise-lookup/`, set names in `set.txt`; `none` reads nothing) and prints each result with its proof. It writes nothing. Search has a limit of 500 an hour, shared with news search: run one lookup at a time.

## Trackers


- **Expected.** Days from a raise to the first new posting, learned from
  companies whose board was tracked before the raise (or whose ATS publishes
  posting dates). Estimates for industry + round are shrunk toward the round,
  and the round toward stated priors (`TIMING_PRIORS`, an assumption until data
  accumulates). Output: start, likely and end dates (p25, median, p75), the
  basis, sample size and confidence. Status is `hiring`, `expected`, `quiet`
  (window passed, no posting) or `no_recent_raise`.
- **Next roles.** The 3 roles with the highest chance of a new post in 30 days,
  plus `early_signal`: the most probable role with no open job (weak evidence).
  A logistic regression over the company's own board (`lib/radar/next-roles.ts`),
  for Ashby boards only. `scripts/radar/next-role-fit.ts` tests it on past
  periods, then writes the parameters with `--write`. It is free. The test of
  22 December 2026 gave 66% for one of 3 correct, against 63% for the 3 most
  common roles. The first run of each week stores all probabilities in
  `next_role_forecasts`. Rows never change, and the job scores them after 30 days.
- **Ghost.** Neutral posting-health score from 0 (fresh) to 100, with receipts:
  share open over 60 and 90 days, reposts within 30 days (board reposts plus LinkedIn reposts, with job ids, urls and dates), days since the last
  new role, and openings against headcount growth. Needs 3 or more open roles.

## Interfaces

- `GET /api/v1/raises?days=30` — US and Canada raises, newest first.
- `GET /api/v1/trackers?view=expected|posting_age` and `?company=<domain>`.
- `POST /api/mcp` — remote MCP server (Streamable HTTP, stateless). Tools:
  `search_jobs`, `get_company`, `list_raises`, `list_changes`, `get_trackers`,
  `list_x_signals`.
- Internal, token-protected: `GET /api/internal/radar/context`,
  `POST /api/internal/radar/import`.

## Storage

`drizzle/0018_free_check.sql` adds `free_check_ledger` (per-run, per-method attempt counts for the free checks).

`drizzle/0016_radar_confirm_reposts.sql` adds nullable `raises.confirmed_by/confirmed_at/confirm_status` and `linkedin_postings.reposted` (the app adds them lazily too).

`drizzle/0015_radar.sql` adds `raises`, `company_profiles`, `x_posts`,
`linkedin_postings`, `headcount_snapshots`, `tracker_snapshots` and
`spend_ledger`. The app also creates them lazily on first use.

## Free checks first

`scripts/radar/free-check.ts` (same as `run.ts free-check`, logic in `lib/radar/free-check/*`) is the owner's "free first, paid only as fallback" path for the two checks that otherwise cost money: raise confirmation (Aviato, $0.01) and LinkedIn headcount (ScrapeCreators or Blitz).

**Page drivers** (`FREE_CHECK_DRIVER=fetch|playwright|camofox`, default `fetch`): `fetch` is plain HTTP with a polite User-Agent. `playwright` is headless Chrome (in Actions, `channel: chrome` like `headless-detect`; set `HEADLESS_EXECUTABLE` for a local binary). `camofox` talks to a Camofox browser server over REST. robots.txt is honored for company sites, through `lib/public-web.ts`. LinkedIn is the one exemption: its robots.txt disallows every bot, and reading its public pages is against LinkedIn's terms. So the headcount half is OFF unless the owner sets `FREE_CHECK_LINKEDIN=on` (their call), and requests are spaced `FREE_CHECK_LINKEDIN_DELAY_MS` (3000) apart.

**Raise confirmation** covers raises with no `confirm_status`, announced in the last 45 days, newest first, at most `FREE_CHECK_MAX_RAISES` (60) per run. Sources in order, first confirmation wins:

1. SEC EDGAR full-text search (`efts.sec.gov`, needs `SEC_USER_AGENT`): a Form D filed within 60 days by an entity whose normalized name equals the company's. Receipt: the filing. The filing's amount is read when we have one and noted, never required.
2. Google News RSS: a headline from a publisher other than the original source, naming the company as a whole phrase plus a funding word, within 45 days, whose round matches (ours known, not inferred) or whose amount is within 25%. A headline naming a different round or amount and nothing matching gives `conflicting`.
3. The company's own site: `/`, `/blog`, `/news`, `/press`, `/newsroom` mentioning the round or amount in a funding sentence. Site mentions never produce a conflict (pages list old rounds).

Short or common one-word names ("Moss", "Mercury") need more: Form D needs a matching state or amount, a headline needs the amount (or the domain), and they are never marked conflicting. Results are stored with `confirmed_by` `free:sec` | `free:news` | `free:site`, the receipt URL is appended to the raise's evidence, and only unconfirmed raises are updated (import kind `confirmations`; it never changes amount, round or confidence, unlike the Aviato path which rewrites whole records). `not_found` is stored only once a raise is `FREE_CHECK_NOT_FOUND_AFTER_DAYS` (14) old, with `confirmed_by=free:none`; younger raises are retried next run.

**Headcount** reads the public LinkedIn company page of companies with a stored LinkedIn URL and at least one opening, skipped when they already have a snapshot this month, at most `FREE_CHECK_MAX_HEADCOUNT` (40) per run, rotated daily. Exact sources: "View all 1,234 employees", JSON-LD `numberOfEmployees`, "N employees on LinkedIn". "Company size 51-200 employees" is a range: reported, never stored as a count. Authwall, login redirect, HTTP 999/429 or a challenge page is `blocked`. The page title must name the company. Stored as source `free:linkedin-public` through the normal `headcount` import.

**Reliability ledger** (`free_check_ledger`, `drizzle/0018_free_check.sql`, also created lazily): per run and method, attempts, answered, blocked, errors. "Answered" means the source gave a usable response (a Form D search that finds nothing is answered; a LinkedIn page with no count is an error). The run summary shows per-method rates over the last 7 days plus the run. If a method has `FREE_MIN_ATTEMPTS` (10) or more attempts and answers fewer than `FREE_MIN_RELIABILITY` (0.5), the report and a workflow warning say "paid fallback recommended". Nothing is enabled automatically.

**Paid fallback**, per item and only when the free route could not answer (all sources blocked or errored, or `not_found` after the wait): Aviato when `AVIATO_CONFIRM=on` (and `TREG_TOKEN`), Blitz headcount when `HEADCOUNT_PROVIDER=blitz`. Capped by `FREE_PAID_FALLBACK_MAX` (10) per run, `AVIATO_MAX_PER_RUN`, and the Treg monthly cap. With the switches off (the default) the job spends nothing.

### Moving to Camofox on a VPS

Run a [camofox-browser](https://github.com/jo-inc/camofox-browser) server (anti-detect Firefox, REST API) on the VPS, then point the same job at it:

```
export FREE_CHECK_DRIVER=camofox
export CAMOFOX_URL=http://127.0.0.1:9377      # the server's base URL
export CAMOFOX_API_KEY=...                    # only if the server requires one
export OH_SHI_BASE_URL=https://... OH_SHI_INGEST_TOKEN=... SEC_USER_AGENT="Name you@example.com"
# optional: CAMOFOX_USER_ID (default oh-shi-free-check), CAMOFOX_SESSION_KEY (default free-check)
# crontab (daily 14:30 UTC): 
30 14 * * * cd /opt/oh-shi && pnpm exec tsx scripts/radar/free-check.ts >> /var/log/oh-shi-free-check.log 2>&1
```

The client (`lib/radar/free-check/camofox.ts`) opens one tab (`POST /tabs {userId, sessionKey, url}`), reuses it with `POST /tabs/:id/navigate`, reads `GET /tabs/:id/snapshot` (an accessibility snapshot, so JSON-LD is not available and the count must appear as visible text), and closes it with `DELETE /tabs/:id`. All paths are in `CAMOFOX_ENDPOINTS`. It was written from the server's documented API without a live server: check one URL first. SEC and Google News always use plain HTTP.

## Repost vs headcount check

`scripts/radar/repost-check.ts` (workflow `repost-check.yml`, Mondays 14:15 UTC, free) reads our own job history and stored headcount. Jobs are never deleted, and every open and close is logged in `changes`, so no extra storage is needed.

- **New-id repost:** a role closes, and a role with the same title opens under a new posting id within 45 days. Each closed role pairs with at most one later posting.
- **Same posting reopened:** the same posting id closes and comes back. Gaps under 2 days are counted as fetch noise, not reposts.
- **Title matching** keeps seniority and team, so a Senior role closing and a Staff role opening is not a repost. A bracketed or dashed tail is dropped only when it looks like a place, so the same role in NYC, SF and Toronto counts as one distinct role.
- **Verdicts:** `reposting_while_flat` means 2 or more reposts and LinkedIn headcount growth of 2% or less over 60 days or more. `many_openings_while_flat` means distinct open roles are at least 15% of headcount and growth is flat. Without two snapshots 60 days apart, the verdict is `needs_headcount`.
- **LinkedIn reposts:** this is what a repost means to a job seeker. (a) The crawl4ai card text `Reposted N days ago` is parsed into `linkedin_postings.reposted` (case-insensitive, sticky once set) and `posted_on` is kept. (b) From our own LinkedIn history: the same company, same normalized title and same location (when both are known, so one role in three offices is not a repost) under a new LinkedIn job id within 45 days after the earlier id was last seen, or while it is still listed. (c) Both feed the ghost tracker's repost component (`linkedin_reposts_180_days` receipt with job ids, urls, dates) and `scripts/radar/repost-check.ts` (the `Reposts` column shows board + LinkedIn, and the receipts list the job ids and urls). A role counted as a board repost is not counted again. LinkedIn is crawled only for companies with no board, every 14 days or more, so last-seen dates are coarse.
- **Limits:** a repost can be a second hire or a failed hire. LinkedIn counts lag by 1 to 3 months and net out attrition, so they understate hiring. Treat a verdict as a reason to hand-check, not as proof.

## Catching mistakes early

Every run checks its own health and writes a report to the GitHub run page (the run's Summary tab):

- **Run turns red** (GitHub emails the repo owner) when a source returns nothing or errors (SEC, news feeds, every X search), or when more than 20% of LLM calls fail.
- **AI money and raises**: the raise steps (`form-d`, `news`, `news-search`) may use the AI money that `LLM_RESERVE_USD_PER_DAY` keeps for the post scans, because they cost about 1 cent a day. A news story that gets no answer from the AI waits in the state file (`waiting`, 14 days at most) and the next run asks again. An SEC day with an unanswered raise stays open for 14 days, and the X scan looks back to the last day on which the AI answered for every post (7 days at most). A run with no AI money left stays green but shows a warning; the alarm issue names the limit, but in the last 4 days of a month it is a known pause: the watch report names it and there is no alarm. The post scan then searches nothing and ends green with the warning "AI money used up"; no answer for any other reason still ends red. The test scan of a pull request reads 12 posts at most and never uses the money kept for the daily scan. `pipeline-watch.mjs` turns red when the newest raise is older than 4 normal days (holidays, slow seasons and Saturdays do not count).
- **Warnings** on the run page cover: LLM replies cut off before answering, X batches that fell back to rules, kept X signals with no country (the US/Canada filter can't judge them), Form D raises matching no known company, and the recall check below.
- **The three mistakes that matter most come first in the report**: (1) every raise going on the board, after a strict second LLM check that holds back funds, SPVs, debt, old rounds, roundups and wrong names, with the reason for each one held back; (2) X hiring leads rated strong (a named employer posting its own role) or weak (operators, recruiters or vague "DM me" posts), where only strong leads are shown; (3) new companies that raises would add, flagged when they look like a fund, nearly match a company we already track, or show up under two names in one run.
- **Recall check**: each X run sends 20 posts that the rules dropped to the LLM. Anything it calls a signal is kept and listed as a rules blind spot.
- **Hand-check table**: every kept decision per source, plus 10 sampled drops, so a weekly skim catches false positives and misses. Tested models and hand labels live in `evals/fixtures/llm-bench.json`. Re-run the comparison with the "LLM bench" workflow (name the models you're testing, since each run costs money).

- **Free blind-spot checks**: guessed domains must name the company on their homepage; rounds announced more than 60 days ago, or with a Form D first sale more than a year before the filing, are rejected as old; companies that raised 14-120 days ago with no job board are listed; 10 postings open for more than 90 days are rechecked to see if they're still live (ghost check); unusable replies are counted per OpenRouter provider (cheapest-first routing includes 4-bit providers).
- **Raise recall vs roundups**: when a feed carries a weekly "biggest funding rounds" roundup, the LLM pulls out its deals, the report shows how many US/Canada deals we already had, and the missed ones go through the second check and are added.
- **HQ lookup**: new companies from X raises with no stated country get their LinkedIn HQ looked up (homepage link, then `scrapecreators.x.v1-linkedin-company`, ~$0.002 each, at most 15 a run, ~$0.10/mo). Anything outside the US and Canada is dropped.

LLM reasoning stays at `max` (the user's choice, 2026-12-11): mistakes matter more than the roughly $1/month it adds.
