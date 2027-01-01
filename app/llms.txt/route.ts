import { conditionalResponse } from "@/lib/conditional-cache";
import { claudeConnectorLink, siteOrigin } from "@/lib/connect-agent";

export async function GET(request: Request) {
  const origin = siteOrigin(request.url);
  const body = `# OH SHI - Startup Hiring Intelligence

OH SHI, the Operational Headquarters for Startup Hiring Intelligence, is a public source of startup hiring facts for humans and AI agents.

## Connect an agent
MCP server (Streamable HTTP, read-only, no sign-in): ${origin}/api/mcp
Claude: open ${claudeConnectorLink(`${origin}/api/mcp`)} and select Add.
One-click buttons for other apps: ${origin}/connect
ChatGPT: Plugins > plus button > Add custom MCP server (needs developer mode).
Hermes: hermes mcp add ohshi --url ${origin}/api/mcp (answer n to the authentication question)
Claude Code: claude mcp add --transport http ohshi ${origin}/api/mcp
Only web links? Read ${origin}/skill.md: it has a ready search link for each kind of work.
No MCP, but JSON is fine? Open ${origin}/api/v1/intelligence?view=jobs&format=short&q=chief+of+staff+in+New+York
and change q. format=short gives up to 30 short candidates from the last 14 days, best match first. Some do
not fit: compare each one with every wish of the person, drop the misfits and show at most 10. Add
posted_within_days=0 for any age, and offset=30 for the next ones. q takes a plain sentence ("sales
jobs in New York over $120K") or job titles separated by "or", with a place. understood_as shows how
q was read. When no_match is present no job fits: say so to the person first; the jobs are then only
the closest ones, each with why_not_a_full_match. Do not send a resume or personal details. Without format=short each job holds all its facts. The posting text is only on the employer's page (url).
OH SHI does not know the person. It gives facts and links; it does not apply or contact people. Match jobs to them with what you know: search once per
target role (or ask one question if you know nothing about them), and send their visa, citizenship, experience and
excluded-company rules as filters (see "Visa, citizenship and experience" below).

## Freshness, sectors, and scoring
Canonical ATS and permitted first-party career sources are rechecked on a per-board schedule: every 8 hours for recently funded or recently changed boards, 12 to 24 hours for others, every 3 days for dormant ones.
Industry labels remain as sourced and are also normalized into a stable public sector
taxonomy for filtering, aggregation, and movement views. When an industry is missing,
high-confidence company and domain context can provide the sector; records without a
reliable signal are returned as sector Other. Raises come from separate daily
jobs. The /exports/daily-changes.json compatibility surface is a daily changes
export and does not mean canonical jobs refresh only once per day.

Hiring signal is a directional 0–100 measure of observed hiring momentum, not a
probability or calibrated forecast. Its components are open-role volume (0–30),
90-day net role growth (0–30), funding stage and recency (0–25), and canonical-board
freshness (0–15). Evidence confidence is separate and measures evidence quality:
verification recency (0–40), canonical-board coverage (0–30), company-record
completeness (0–20), and independent-source corroboration (0–10).
The 30-day change is roles opened minus roles closed from the change feed during the
last 30 days; no events in that window is reported as flat.

## Preferred entrypoint
- Intelligence capabilities: ${origin}/api/v1/intelligence
- Jobs: ${origin}/api/v1/intelligence?view=jobs
- Companies: ${origin}/api/v1/intelligence?view=companies
- Market movements: ${origin}/api/v1/intelligence?view=movements
- Sector totals: ${origin}/api/v1/intelligence?view=sectors
- Coverage and freshness: ${origin}/api/v1/coverage
- How it works: sources, counting rules, data age and known gaps (human page): ${origin}/how-it-works
- Job boards and their check schedule (last/next check, tier, failures, open jobs; ?company=<id>): ${origin}/api/v1/boards
- Pipeline health (last refresh run, alarms, canaries, test canary, closure rules): ${origin}/api/v1/pipeline
- Verified off-board openings: ${origin}/api/v1/off-board-openings
- Off-board hiring signals: ${origin}/api/v1/signals
- Recent US/Canada raises (human page): ${origin}/raises
- Recent raises (JSON, days/limit/offset; round_from and round_to for the round range; named=1 for rounds that a source named; quiet=1 for raises known only from an SEC filing, at companies with open jobs): ${origin}/api/v1/raises
- Hiring outlook trackers: ${origin}/api/v1/trackers?view=expected and ?company=<domain>
  next_roles holds the 3 most probable types of role for new posts in 30 days, with tested percentages.
  early_signal is a type with no open job, and it is weak evidence.

Call the capabilities URL first. It lists every supported filter. Unknown filters,
invalid values, and malformed cursors return HTTP 400 rather than silently returning
unfiltered data. Pass page.next_cursor unchanged with the same view and filters.
Company pages default to 10 records; movement pages default to 25.
Default job results use one shared deterministic company-diverse ranked
round-robin order across the browser, preferred API, and compatibility API.
Job queries default to status=verified_open, execute in D1, and return page.total
for the complete matching dataset. Supported job sorts are signal, title,
title_desc, company, company_desc, sector, dept, loc, comp_low, comp_high,
recent, oldest, listed, listed_oldest, posted_oldest, newest_match (best match, then newest), and posted (newest employer posting date first); every order has a stable job-id tie-breaker.
The q parameter also accepts deterministic natural-language job requests. It can
match job titles ("or" separates them), resolve role aliases, remote/hybrid/on-site arrangements, employment types, company
phrases, company stage, locations, and relative date phrases such as "posted in the last 7 days".
posted_since filters on the employer's posting date; new_since filters on the day OH SHI first
saw the job, which is later for a newly added board. Resolved values
are returned in applied_filters. Explicit filters override values inferred from q.
Canonical employment_type values are Full time, Part time, Contract, Temporary, and
Internship; common aliases such as full-time, contractor, temp, and intern are accepted.
Canonical role_family values are People operations, GTM, Operations,
Data and research, Engineering, Product, and Other. The aliases people and
people_operations map to People operations; call the capabilities endpoint for
the complete alias map. Unknown role families return HTTP 400.
Jobs carry a market label: us, remote_us, canada, remote_canada, us_and_canada,
remote (no country given), or other. Filter with country=us, country=ca, or
country=not_stated; a job open in both countries matches us and ca.
Add has_pay=true to keep only jobs whose posting states pay (compensation is quoted,
never estimated; "See posting" means the posting states none). min_pay=120 and max_pay=160
are in thousands of dollars a year (or dollars from 1000 up): min_pay keeps jobs whose
stated range reaches it, max_pay keeps jobs whose stated range starts at or below it, and
both keep jobs whose stated range overlaps both limits. Jobs that state no pay do not match
unless include_unstated=true. my_years=3 (0 to 10) gives jobs that ask for 3 years of experience
or up to 2 fewer; 0 = jobs that ask for at most 1 year, those that ask for none first; 10 = 8 or
more years. Jobs that state no years do not match unless include_unstated=true; with my_years 0 to 2
and include_unstated=true, a senior title still leaves out a job that states no years. max_years=3
alone drops jobs that ask for more years and keeps jobs that state no years. Do not send my_years
and max_years together.
include_unstated=true also keeps jobs that state no pay or no years when min_pay, max_pay or
my_years asks for them; a job with a stated value outside the range never matches. The answer has
unstated: how many jobs fit all else but are hidden because they state no pay or no years; it is
null when no such filter is set or include_unstated is on.
stage filters by company stage: Bootstrapped (only companies that say so themselves),
Pre-seed, Seed, Series A, Series B and later rounds; early means Seed and Series A, and
unknown means no known stage. Each job has postingKind: role (one
real opening), open_application ("General application", "Create your own role": no role named, the
person pitches what they want to do), role_pool (a standing pool for one role or team, such as
"Software Engineer - Future Openings") or on_call (freelance, 1099, per diem, PRN). Open jobs show
only role by default. Ask for the rest with posting_kind=open_application, role_pool, on_call, pitch
(the first two) or any (all kinds). Long-open, repost and new-job counts use real roles only.
Companies carry a discoveryStatus:
board_active, board_failing, board_quarantined, board_pending, or no_board.

## Visa, citizenship and experience
Simple rules read these facts from the posting text. Each job has visaSponsorship (offered,
limited, not_offered, not_stated), workEligibility (us_citizens_only, us_persons_only,
us_persons_or_licence, not_stated) and minYearsExperience (null = not stated; 0 = 0 years is enough). not_checked
means the text was not read yet. Most postings say nothing about visas: not_stated is not
a "no". These filters keep not-stated jobs: hide_no_sponsorship=true, hide_us_persons_only=true
and max_years=3. my_years and pay filters need include_unstated=true to keep not-stated jobs.
visa=offered keeps only postings that promise sponsorship. Send
exclude_companies=acme,example.com with each request to leave companies out; the list is not
stored, and names that match no company come back in unknown_excluded_companies.
Read the posting before you apply: the rules can miss an unusual sentence.
MCP and format=short answers also give company_past_h1b, from US Labor Department and immigration
agency records: how many H-1B petitions were approved for the company (new and renewed) and the
latest US fiscal year (it ends on 30 September). It is about the company, not the job, and it is
no promise. "no record found" is not a "no": a company can be new, or use another legal name.

Alarm testing: /api/v1/pipeline lists canary boards checked every run and a
deliberately broken test canary (greenhouse:ohshi-test-canary-broken). An operator
switches it on with POST /api/internal/test-canary {"broken": true} (ingest token);
the next refresh must then report lastRun.status "failed" with a canary_failed
alarm. It switches itself off after 24 hours. No real board or job is touched.
Anyone can run the alarm code against deliberately bad inputs (broken canary,
board failing twice, zero boards, stalled scheduler) at /api/v1/pipeline/selftest;
every case must report runStatus "failed".

The compatibility /api/v1/jobs endpoint is bounded to 100 records per response
(100 by default). With q it reads the sentence as the website does; no_match and
why_not_a_full_match then mean that data holds only the closest jobs. Use its cursor or, preferably, the incremental flow below; do
not plan for a whole-dataset response.
The after movement filter is exclusive; use the exact ISO-8601 boundary you want
excluded.

Capability availability is live data, not a promise that a configured surface
currently contains records. Read data.capabilityAvailability from /api/v1/coverage
or data.availability on the signal endpoints. An unavailable investor filter has
no published permitted relationships and will return no matches; dormant means a
pipeline is configured but currently publishes zero qualifying records.
Stable public representations include an ETag. Send If-None-Match with the saved
ETag; an unchanged representation returns HTTP 304 without retransmitting its body.
Coverage also separates the discovery registry from the operational queue in
data.discoveryFunnel. The registry's eligibleForPromotion and permissionExcluded
reconcile to promotionUniverse; the queue's autoEligible and permissionExcluded
reconcile to queue.total. Permission-excluded candidates are never fetched
automatically. eligibleNeverQueued and eligibleQueued partition permitted registry
work. readyToProcess mirrors permission, review, version, and retry-time gates;
reviewGated, retryDue, and retryDeferred expose held work. queue.outcomes contains
normalized outcomes only for auto-eligible candidates, while needsReviewReasons retains bounded
operator diagnostics without exposing company or domain identities.
Protected operator review is an explicit manual workflow and is not the automatic
discovery processor.

## Natural-language request recipes
- "Open remote Operations jobs":
  ${origin}/api/v1/intelligence?view=jobs&status=verified_open&role_family=Operations&remote_status=Remote
- "High-confidence companies in Healthcare":
  ${origin}/api/v1/intelligence?view=companies&sector=Healthcare&min_confidence=80
- "What changed at Cognition since July 1, 2026?":
  ${origin}/api/v1/intelligence?view=movements&company=cognition&after=2026-07-01T00%3A00%3A00Z
- "Which sectors are gaining roles?":
  ${origin}/api/v1/intelligence?view=sectors
- "Funding movements, ten at a time":
  ${origin}/api/v1/intelligence?view=movements&type=funding&limit=10
- "Bundle openings by sector and day":
  ${origin}/api/v1/intelligence?view=movements&group=sector_day&type=opened

Responses use camelCase record fields. Each envelope includes schema_version,
generated_at, data_as_of, applied_filters, page, methodology_version, license, and
data. Company records include signal and confidence calculation receipts. Movement
records include underlying jobs, stable record IDs, and source URLs.
Funding movements come from separate daily jobs, remain standalone company
movements, and always include a navigable official-company or reputable-publication source URL.
The affected company's directional score is recomputed when newer funding is published.

## Incremental job synchronization
1. Run an initial jobs query and store its incremental.after value together with
   your search filters. That value is captured before the query, so a concurrent
   change may be replayed but cannot be skipped.
2. Call incremental.changes_url. The feed is ordered by the exclusive tuple
   (occurredAt, id), returns at most 100 events, and supplies page.next_cursor.
3. Pass that cursor unchanged as /api/v1/changes?cursor=... until page.has_more is
   false. Persist the returned cursor only after durably applying the whole page.
4. For job_opened, job_updated, and job_closed, fetch /api/v1/jobs/:entityId and
   re-evaluate the original filters. Insert/update a matching record; remove it from
   that filtered result when it no longer matches. Closed jobs remain fetchable.

Retries are safe: replay the same cursor until the whole page commits locally and
deduplicate by event id. Events that share occurredAt are not skipped because id is
part of the checkpoint. HTTP 410 checkpoint_expired means retained history no longer
covers the checkpoint; discard the local checkpoint, run a fresh initial jobs query,
and resume from its new incremental.after value.

Timestamp meanings: firstSeenAt is Oh Shi's first observation; lastSeenAt is the most
recent complete source observation; sourceUpdatedAt is a source-provided update time
when available; lastVerifiedAt is Oh Shi's successful canonical verification time;
closedAt is the confirmed closure time; occurredAt is the event observation time.

## Compatibility and bulk endpoints
- Companies: ${origin}/api/v1/companies
- Jobs: ${origin}/api/v1/jobs
- Changes: ${origin}/api/v1/changes
- Coverage: ${origin}/api/v1/coverage
- Verified off-board openings: ${origin}/api/v1/off-board-openings
- Off-board hiring signals: ${origin}/api/v1/signals
- Company JSONL: ${origin}/exports/companies.jsonl
- Job JSONL: ${origin}/exports/jobs.jsonl
- Daily changes export: ${origin}/exports/daily-changes.json

Job states are verified_open or verified_closed; collection queries default to open.
Treat canonicalUrl as the
application source. Job provenance includes rawUrl, evidenceUrl, discoveryChannel,
parserVersion, snapshotRunId, firstSeenAt, lastSeenAt, sourceUpdatedAt, and
lastVerifiedAt. linkedInPresenceState is confirmed, not_observed, or unknown;
not_observed is not a claim that a role is absent from LinkedIn and must be
interpreted only with its evidence URL and check timestamp.
OH SHI gives facts about a job, not the employer's text. summary is written by OH SHI
from those facts, and skills lists tools and skills that the posting names. description
is always null and descriptionAvailable is false; read the full posting at descriptionUrl.
Hiring signal is a directional momentum score, not a probability.
Evidence confidence measures source completeness and verification freshness.
Off-board hiring signals are a separate, expiring evidence class. They are not
verified openings, never contribute to verified-open counts, and never influence
canonical closure. Use only the unexpired records returned by /api/v1/signals.
Off-board verified openings are canonical jobs discovered through permitted
off-board evidence and re-verified by exact role URL on a complete current
employer or documented public-ATS source. They remain part of the canonical job
count and are listed with their original evidence at /api/v1/off-board-openings.
Software license: MIT. Project-owned factual exports: CC BY 4.0. Third-party source rights remain with their owners.
The data license does not cover details of people (names, handles, job titles, profile and post links).
Use them only to contact one person about a job. Do not build lists of people or send mass messages.
A person can ask for removal at ${origin}/removal. Privacy: ${origin}/privacy. Terms: ${origin}/terms.
`;
  return conditionalResponse(request, body, {
    contentType: "text/plain; charset=utf-8",
    cacheControl: "public, max-age=3600",
    validator: body,
  });
}
