# Use the data

Today, everything here is free to read and needs no account.

## With an AI agent

To let your AI assistant search our jobs, add this address to it. The technical name is an MCP server.

```text
https://ohshi.work/api/mcp
```

It only reads. It has no sign-in. The [connect page](https://ohshi.work/connect) has the steps for each app.

| Tool | What it gives |
| --- | --- |
| `search_jobs` | Open jobs from a plain sentence or filters |
| `get_job` | One job, with its facts and history |
| `get_company` | One company, with its jobs and latest raise |
| `list_raises` | Recent raises |
| `get_trackers` | Companies that can start to hire soon, and long-open postings |
| `list_x_signals` | Recent public hiring posts |
| `get_coverage` | How much we cover, and how fresh it is |

Keep your resume with your own agent. OH SHI needs only the search.

## With the API

```bash
curl "https://ohshi.work/api/v1/intelligence?view=jobs&q=sales+jobs+in+New+York&limit=25"
```

`https://ohshi.work/api/v1/intelligence` lists the views and filters. An unknown filter gives an error, not a wrong answer. A sentence can also hold a pay range ("between $120K and $160K"), an industry from our list ("sales jobs in Financial Technology") or "bootstrapped startups". For pay, use `min_pay` and `max_pay`. For experience, send `my_years` (0 to 10) for the years the person has: it gives jobs that ask for that many years or up to 2 fewer (0 gives jobs that ask for 0 to 1 year, those that ask for none first), and `max_years` gives a ceiling. Jobs that state no years do not match `my_years` unless you add `include_unstated=true`; with `my_years` 0 to 2 a senior title still leaves them out. `max_years` alone keeps them. The same flag also keeps jobs that state no pay when a pay filter asks for pay. The answer field `unstated` says how many jobs fit all else but are hidden because they state no pay or no years. For more jobs, send `page.next_cursor` back unchanged.

## As files

- [jobs.jsonl](https://ohshi.work/exports/jobs.jsonl): all jobs
- [companies.jsonl](https://ohshi.work/exports/companies.jsonl): all companies
- [daily-changes.json](https://ohshi.work/exports/daily-changes.json): what changed

## To follow changes

1. Do a search and keep `incremental.after`.
2. Read `/api/v1/changes` from that point.
3. Save the new cursor only after you saved the full page.
4. If you get HTTP 410, start again from step 1.

## Rights

The code has the [MIT license](../../LICENSE). Our own data has [CC BY 4.0](../../DATA-LICENSE.md). Names and other details of people are not in that license. This is why we say "open source" for the code only. Company names, logos, posts and job texts belong to their owners.
