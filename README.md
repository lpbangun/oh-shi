# OH SHI

[![CI](https://github.com/lpbangun/oh-shi/actions/workflows/ci.yml/badge.svg)](https://github.com/lpbangun/oh-shi/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/Code-MIT-111111.svg)](LICENSE)
[![Website](https://img.shields.io/badge/Website-ohshi.work-ff6b5b.svg)](https://ohshi.work)

**Startup jobs in the US and Canada, read from each company's own job board.**

Describe the job you want in a plain sentence. OH SHI shows the open jobs that
fit, with pay, experience and dates when the company states them, and a link to
the original posting. You apply on the company's own page.

**[Open the site](https://ohshi.work)** ·
**[Connect your AI agent](https://ohshi.work/connect)** ·
**[See how it works](docs/wiki/README.md)**

![A search for "GTM engineer in New York" on ohshi.work: the results open, then one job with its pay, location and first listed date](docs/assets/search-demo.gif)

> Recorded on the live site on 31 December 2026. Jobs and counts change each day.

## What you get

- **Open jobs.** Search by role, place, pay, experience, company stage and industry.
- **Early signals.** Public posts from people who say that they are hiring.
- **Raises.** Startups that raised money recently, with the source and their open jobs.
- **What to Look Out For.** Jobs posted again and again, or open for more than a year.
- **The same data for software.** An MCP server for AI agents, a JSON API and files.

## The rules

1. **Only the employer's own page proves that a job is open.** News, posts and
   lists are hints.
2. **One bad read never closes a job.**
3. **What we do not know stays empty.** We do not guess pay or dates.
4. **An estimate is called an estimate.**

The [wiki](docs/wiki/README.md) explains each rule with a graph and names the
code that does it. The [source policy](docs/discovery-sources.md) lists what we
read and what we do not.

## Use it with your AI agent

Paste this line into your agent:

```text
Read https://ohshi.work/skill.md and find me startup jobs that fit me.
```

Or add the MCP server `https://ohshi.work/api/mcp`. It only reads, and it needs
no account. The [connect page](https://ohshi.work/connect) has the steps for each app.

## Use the API

```bash
curl "https://ohshi.work/api/v1/intelligence?view=jobs&q=sales+jobs+in+New+York&limit=25"
```

| Address | What it gives |
| --- | --- |
| [`/api/v1/intelligence`](https://ohshi.work/api/v1/intelligence) | Jobs, companies, movements and sectors, with all filters |
| [`/api/v1/changes`](https://ohshi.work/api/v1/changes) | What changed since your last read |
| [`/api/v1/coverage`](https://ohshi.work/api/v1/coverage) | How much we cover, and how fresh it is |
| [`jobs.jsonl`](https://ohshi.work/exports/jobs.jsonl), [`companies.jsonl`](https://ohshi.work/exports/companies.jsonl) | All jobs and all companies as files |
| [`llms.txt`](https://ohshi.work/llms.txt) | The full guide to the API, for software and agents |

More: [Use the data](docs/wiki/use-the-data.md).

## How it works

```mermaid
flowchart LR
  accTitle: How OH SHI works
  accDescr: Scheduled jobs read company job boards, funding news and hiring posts. They write to one database. The website and AI agents read the same data.
  SOURCES["Company job boards, funding news, hiring posts"] --> JOBS["Scheduled jobs check and compare"]
  JOBS --> DB[("One database")]
  DB --> UI["Website"]
  DB --> API["AI agents, API and files"]
```

The site is one Cloudflare Worker with a D1 database. GitHub Actions run the
scheduled jobs. The refresh of the job boards runs all day. A new round starts at
minute 30 every four hours, and each board gets a check about every 8 hours to 3 days. See
[what runs each day](docs/wiki/daily-jobs.md) and the
[architecture](docs/architecture.md).

## Run it on your computer

You need Node.js 22.13 or newer and pnpm 11.17.0 or newer.

```bash
git clone https://github.com/lpbangun/oh-shi.git
cd oh-shi
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

Open <http://localhost:3000>. The local site has sample data and needs no secrets.
Before you open a pull request, run `pnpm check`. The
[map of the code](docs/agent-map.md) shows where each part is.

## Contributing

Contributions are welcome. Start with [`CONTRIBUTING.md`](CONTRIBUTING.md),
which covers setup, change-specific verification, pull requests, and the source
policy checklist. Please also follow the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)
and report vulnerabilities through [`SECURITY.md`](SECURITY.md), not a public
issue.

Good first contributions include documentation improvements, focused UI or
accessibility fixes, deterministic test coverage, and adapter hardening for an
already approved source. Proposals for new data sources should use the source
proposal issue template before implementation.

Maintainers follow [`docs/releasing.md`](docs/releasing.md). Changes are in
[`CHANGELOG.md`](CHANGELOG.md).

## License and data rights

- Source code is available under the [MIT License](LICENSE).
- Project-authored documentation and project-owned factual exports are offered
  under [CC BY 4.0](DATA-LICENSE.md).
- Company names, logos, job descriptions, posts, and other third-party content
  remain the property of their respective owners.

OH SHI publishes concise factual fields and links to canonical evidence; these
licenses do not grant rights to third-party source content.
