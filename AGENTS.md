# Agent rules for OH SHI

OH SHI is a public list of startup jobs in the US and Canada, for people (website) and for agents (API and MCP). Jobs come only from the employer's own job board. The code is one Cloudflare Worker with a D1 database; scheduled GitHub Actions feed it.

**To find where something is, read [`docs/agent-map.md`](docs/agent-map.md) first.** It lists the files for each kind of change, the traps and the scheduled jobs.

## Start and check

```bash
corepack enable && pnpm install --frozen-lockfile
pnpm check                                          # lint, typecheck, evals, build together: under a minute
pnpm check --e2e                                    # also the browser tests: for page, API or MCP changes
node scripts/run-evals.mjs evals/pay-range.test.ts  # one test file
pnpm dev                                            # local site with sample data, no secrets needed
pnpm jobs                                           # every scheduled job: last good run, failures (read-only)
```

A change is done when `pnpm check` passes. If a check cannot run, say so; do not report it as passed.

## How a change gets live

1. Start from **`live/main`**, not `main`. It holds the next release; `main` can be behind it.
2. Open the pull request **into `live/main`** and stop there. CI runs on it.
3. **Only the deploy owner merges to `live/main`**: one agent session that the project owner named. The deploy owner opens one pull request from `live/main` into `main`, with every SQL file and data change named in plain words.
4. **The project owner's merge into `main` is the approval and the deploy.** `deploy-cloudflare.yml` then runs by itself: new `drizzle/*.sql` and `scripts/sql/once/*.sql` files first (once each, recorded in the table `ohshi_applied_sql`; a file that drops or renames a table or column is refused), then `wrangler deploy`, then the live checks (`scripts/deploy/check-live.mjs`). When a check fails, it rolls back to the version before. Do not start it by hand, and do not run `wrangler deploy` yourself.
5. The change is live when that run is green and `deployed_sha` in `https://ohshi.lpbangun.workers.dev/api/v1/coverage` is the merge commit on `main`. The public address is `https://ohshi.work`; the same Worker also answers on workers.dev, which the scheduled jobs and live checks use.

Scheduled jobs also run from `main`, so a change to `.github/workflows/` or `scripts/` starts to work at the same merge, a few minutes before the new Worker is live.

## Always

- **This repository is public.** Do not write secrets, names of private people, server details or unpublished methods in code, documents, commits or pull requests.
- **No invented facts.** A value that we do not know stays empty or "not stated". Only an employer's own board proves that a job is open, and a job closes only after complete checks miss it.
- Do not run a script against the live site if it writes (`OH_SHI_INGEST_TOKEN`), unless the owner asked for that run.
- **No promises about the future in public texts:** not about price, purpose or features. "Free" and "open source" are facts about today.
- **The wiki tells the truth about the code.** A change to a scheduled job, a data source, an AI step, a rule or a page also changes its page in `docs/wiki/`, with its graph, in the same pull request. `evals/agent-map.test.ts` finds some gaps, not all. How to draw: "Change the wiki" in `docs/agent-map.md`.
- Read a file before you trust an old document. `docs/old/` is history, not instructions.

## Cost: cheapest option first

Use this order for every data or AI need. Do not skip a step.

1. **Our own data.** The D1 tables, exports and earlier runs.
2. **Free sources.** Job-board feeds, SEC, RSS, public APIs, free tiers.
3. **The cheapest paid source that has the needed field.** Compare prices on Treg and Monid first; their search is free. Use it only for the records that steps 1 and 2 could not decide.

### Before you pay

- Tell the owner the provider, the price per call, the number of calls and the total. Wait for a "yes" in the project thread.
- Test on a small sample first. Set a cost limit on each call (`maxCost`, or the provider's own cap).
- A "yes" for one test is not a "yes" for daily or monthly use. Ask again for that.
- Use only the AI models that the owner approved. DeepSeek V4.1 Flash is the most expensive one. Each AI step has backup models (`LLM_MODEL_BACKUPS`).
- If a cap stops a check, the answer is "unknown", never "no".

### Paid calls in the code

- **One shared limit.** `PAID_MONTHLY_CAP_USD` covers all paid data and AI calls together (default $10 a month; hosting is not in it, and AI has $8 and Treg $2 of it; other AI jobs leave $0.15 a day for the post scans). `0` stops all paid calls. Do not raise it without the owner.
- **Each step has its own limit and off switch.** Treg endpoints are listed in `TREG_STEPS` (`lib/radar/treg.ts`) with a price, a monthly cap and a step name. `PAID_STEPS_OFF=x-search,llm` stops steps by name. The search check on the website is the step `search-check` ($0.50 a month, $0.05 a day); the Worker gets a changed variable with the next deploy, not at once. An endpoint that is not in the list is refused.
- **Each cent goes in the ledger.** Call Treg through `tregCall` and AI models through `completeJson`, with the ledger from `openRunLedger` (`scripts/radar/ledger.ts`). A decision model (yes/no or one of a list, no text) goes through `decide` in `lib/decision-model.ts`, and the caller books the cost. Do not call a paid API with a plain `fetch`.
- Paid calls that you make by hand through a connector are not in the ledger. Write their total cost in the project thread.

### Before you add a connector or a paid endpoint

Show what it finds that the current tools cannot, on a small sample, with the cost per useful result. If the gain is small, do not add it. More connectors make the bill larger.
