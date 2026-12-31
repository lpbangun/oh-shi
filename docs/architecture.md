# OH SHI architecture

For a task-first guide ("I want to change X, where is it?"), read
[`agent-map.md`](agent-map.md).

This page is the backend-oriented companion to the root [README](../README.md).
It describes the path from permitted evidence to a verified opening and the
public interfaces that expose the result.

## System overview

```mermaid
flowchart LR
  subgraph Inputs["Evidence sources"]
    ATS["Canonical ATS boards"]
    INV["Permitted investor and directory evidence"]
    NEWS["SEC filings, funding news feeds and news search"]
  end

  subgraph Automation["GitHub Actions"]
    DISCOVERY["Four-hour discovery and canonical refresh"]
    FUNDING["Daily raises, raise lookup and funding stage"]
  end

  subgraph Runtime["Cloudflare Worker runtime"]
    WORKER["Cloudflare Worker"]
    ROUTES["Vinext app, pages, and API routes"]
    D1[("Cloudflare D1")]
  end

  ATS --> DISCOVERY
  INV --> DISCOVERY
  NEWS --> FUNDING
  DISCOVERY --> WORKER
  FUNDING --> WORKER
  WORKER --> D1
  D1 --> ROUTES
  ROUTES --> HUMANS["Human job board"]
  ROUTES --> AGENTS["JSON, JSONL, and llms.txt"]
```

The public site and public APIs use the same bounded D1 job-search query. Filters,
sorts, totals, open-by-default behavior, and stable tie-breakers therefore agree;
the browser does not download a separate full job index. People and agents see
the same canonical job state, timestamps, evidence URLs, and score receipts.

## Refresh lifecycle

```mermaid
flowchart TD
  A["Scheduled refresh starts"] --> B["Sync the startup-domain registry"]
  B --> C["Discover newest never-attempted candidates"]
  C --> D["Resolve an employer's canonical careers source"]
  D --> E["Fetch a bounded, complete ATS or structured-career payload"]
  E --> F{"Complete and valid?"}
  F -- "No" --> G["Record failure or quarantine; preserve existing state"]
  F -- "Yes" --> H["Normalize jobs and canonical URLs"]
  H --> I["Match stable observations to canonical jobs"]
  I --> J["Persist openings, closures, provenance, and change events"]
  J --> K["Recompute hiring signal and evidence confidence"]
  K --> L["Publish the UI and machine-readable feeds"]
```

### What makes a refresh safe

- A source must return a complete validated collection before its absence can
  close jobs.
- Provider/source/external-ID identity is preferred; normalized canonical URLs
  and a conservative content match are fallbacks.
- `job_observations` keeps source-level history while `jobs` represents one
  canonical opening.
- Unexpected mass disappearance is stored as a quarantined snapshot instead of
  silently deleting or closing the board.
- Refresh runs are idempotent and carry a run key, parser version, evidence URL,
  and freshness timestamps.
- Scheduled refresh is bounded across employers and serializes alternate
  sources for one employer so identity decisions remain deterministic.

## Storage model

| Area | Tables | Purpose |
| --- | --- | --- |
| Public facts | `companies`, `jobs` | Canonical company profiles and openings consumed by the site and APIs |
| Provenance | `job_observations`, `changes`, `canonical_source_snapshots`, `canonical_snapshot_members` | Source observations, diffs, completeness checks, and reviewable evidence |
| Source registry | `company_sources`, `investor_sources`, `company_investors` | Which employer boards and discovery sources are configured |
| Discovery | `startup_domains`, `discovery_queue`, `discovery_review_batches`, `discovery_candidate_reviews` | Candidate domains, board resolution, and explicit review/activation state |
| Operations | `ingestion_runs`, `ingestion_source_results`, `refresh_runs` | Durable run status, metrics, errors, and idempotency |
| Signals | `hiring_signals`, `hiring_signal_promotions` | Off-board leads kept separate from verified openings |
| Funding | Funding movement records in the migrations and data layer | Dated, idempotent funding announcements and score recomputation |

The schema is evolved through additive SQL files in [`drizzle/`](../drizzle/).
The deploy workflow runs each new file on the live database once, before the new
code (see "Add a stored field" in [`agent-map.md`](agent-map.md)). The runtime also creates
missing tables and columns when its readiness probe in `lib/data.ts` fails.

## Public read path

```mermaid
sequenceDiagram
  participant Client as "Browser or agent"
  participant Route as "Public route"
  participant Query as "Query and derivation layer"
  participant DB as "Cloudflare D1"

  Client->>Route: "GET /api/v1/intelligence?view=jobs"
  Route->>Query: "Validate filters and cursor"
  Query->>DB: "Read canonical records and changes"
  DB-->>Query: "Companies, jobs, movements, coverage"
  Query-->>Route: "Deterministic page + next cursor"
  Route-->>Client: "JSON envelope with freshness metadata"
```

The preferred intelligence endpoint supports the `jobs`, `companies`,
`movements`, and `sectors` views. Compatibility endpoints and JSONL exports use
the same underlying data functions and deterministic ordering. Incremental job
consumers start from the receipt on an initial job query, then advance through
bounded `/api/v1/changes` pages using the exclusive `(occurredAt, id)` checkpoint.
Material updates, openings, and confirmed closures all produce stable events;
expired checkpoints return HTTP 410 and require a fresh initial query.

## Main code paths

| Concern | Primary files |
| --- | --- |
| Human UI | `app/page.tsx` and `app/home/` (home sections, also `/postings`), `app/companies/`, `app/company/`, `app/job/`, `app/raises/` |
| Public API | `app/api/v1/**`, `app/exports/**`, `app/llms.txt/route.ts` |
| Ingestion entry points | `app/api/internal/refresh/route.ts`, `app/api/internal/radar/**`, `app/api/internal/discovery/**` |
| Discovery and refresh | `lib/discovery.ts`, `lib/refresh.ts`, `lib/canonical-refresh-store.ts` |
| ATS adapters | `lib/ats-adapters.ts`, `lib/structured-career-page.ts`, `lib/source-registry.ts` |
| Data access | `lib/data.ts`, `db/index.ts`, `db/schema.ts` |
| Scoring | `lib/hiring-score.ts`, `lib/derive.ts` |
| Scheduled operations | `.github/workflows/daily-refresh.yml`, `scripts/health/start-missed-jobs.mjs` (the clock of the other jobs) |

For source rights, access status, robots handling, and manual-import policy,
see [`docs/discovery-sources.md`](discovery-sources.md).
