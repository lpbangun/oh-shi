# Detect-Yield Lane Benchmark

**Owner:** Pi / gpt-5.6-sol  
**Freeze note:** This benchmark is immutable after it is written. Do not revise it to fit an implementation or its results.

## Decision rule and scoring

Score every criterion below independently from **0.0–10.0** using reproducible command output and inspected assertions, not intent or prose. The lane converges only when **every criterion is at least 9.0**. A failing command, skipped assertion, unavailable fixture, or unevidenced claim caps the affected criterion below 9.0. Keep the command output (including exit status and tested revision) as the score evidence.

Common anchors:

- **0.0:** absent, out of scope, or contradicted by the implementation.
- **5.0:** partial behavior exists, but the criterion's required command or material assertion fails/is missing.
- **9.0:** all criterion-specific evidence listed in the table passes exactly as written.
- **10.0:** 9.0 is satisfied plus materially broader, deterministic coverage within the same scope; extra code volume, live-network luck, or unsupported ATS coverage earns nothing.

| Stable id | Named criterion | What 9.0 means (command evidence, not vibe) |
|---|---|---|
| `DY-YIELD-01` | Verified recovery from `canonical_ats_not_detected` | A deterministic `evals/detect-yield.test.ts` (which may be added in this worktree) uses a frozen, fixture-backed cohort explicitly marked as having the pre-change terminal error `canonical_ats_not_detected`. It proves at least **5** cohort members and at least **25%** of the cohort now resolve to the correct existing-adapter board, survive complete canonical fetch validation, contain at least one verified US-eligible open job, and reach the activation-eligible result. It also proves no previously detected positive control regresses. The targeted detect-yield command exits 0 and prints the fixed cohort denominator, baseline misses, recovered count, provider/board identities, and positive-control count. Cases cannot be selected after observing the implementation. |
| `DY-EXISTING-ADAPTERS-02` | Existing-adapter-only detection breadth and identity | Fixture-backed tests exercise the changed discovery paths and assert exact provider, board ID, and canonical careers URL. Every successful case is one of `ashby`, `greenhouse`, `lever`, `workable`, `recruitee`, `personio`, `smartrecruiters`, or `structured`; no adapter/provider is added. Existing link, redirect, embed, slug, and first-party structured discovery behavior touched by the change has a positive and a collision/false-positive control. The targeted discovery, benchmark, and ingestion commands all exit 0. |
| `DY-FAIL-CLOSED-03` | Completeness and ambiguity remain fail-closed | Deterministic assertions prove all three required negatives end without activation or an enabled source: **(a)** an ATS detection followed by an incomplete/malformed canonical payload, **(b)** a site advertising multiple distinct ATS boards, and **(c)** an unsupported external career host. The assertions check the terminal outcome/error (`canonical_fetch_failed` or incomplete-payload error, `multiple_canonical_ats_candidates`, and `unsupported_external_career_system`, respectively), not merely a nullable helper return. They also prove unsupported external hosts are not fetched. Targeted canonical-source, ingestion, and detect-yield commands exit 0. |
| `DY-CANONICAL-04` | Canonical verification gates activation | Tests prove newly recovered detections cannot activate on link/slug evidence alone: activation requires a complete canonical payload and at least one normalized US-eligible open listing. Empty complete boards, non-US-only boards, malformed successful responses, identity collisions, and unsafe board identifiers do not activate. The ingestion and detect-yield commands exit 0 with exact state/error assertions. |
| `DY-REGRESSION-05` | Repository quality and discovery regression suite | All targeted tests pass, followed by `pnpm quality` (the repository's typecheck + full eval + production build) exiting 0 on the scored revision. No test is skipped, focused with `.only`, relaxed, or replaced by a live-network assertion. |
| `DY-jobsss-CONSUMER-06` | Jobsss consumer receives OH-SHI listings | The exact launcher smoke below invokes `/home/logani/projects/jobsss/./bin/jobsss mcp`, creates an `ohshi` saved search using Jobsss's frozen `ohshi-intelligence.json`, calls `search_jobs`, and asserts successful retrieval of every fixture row with OH-SHI/provider provenance. It exits 0. This is invocation-only: no Jobsss product or fixture file is edited. |
| `DY-SCOPE-07` | Scope, rights, and architecture containment | Inspection of the scored diff shows only detection/yield logic, worktree tests/fixtures, and necessary worktree documentation changed. It adds no ATS, account system, CLI, MCP, installer, Vinext/D1 rewrite, merge/deploy machinery, or edits under `/home/logani/projects/jobsss`; robots/public-web bounds and fail-closed semantics remain intact. The diff command plus all tests exit cleanly. |

A 10.0 for `DY-YIELD-01` additionally requires at least 8 genuine recoveries and at least 40% of the frozen cohort, with all 9.0 safeguards still passing. A 10.0 for any other criterion requires additional deterministic edge coverage of that same criterion without weakening its 9.0 requirements.

## Exact commands from the OH-SHI worktree root

Start in the implementation worktree:

```bash
cd /home/logani/projects/oh-shi-worktrees/detect-yield
```

### Targeted node:test evals

`run-evals.mjs` is the repository's node:test launcher (it runs `tsx --test`). The first three commands exist now; `evals/detect-yield.test.ts` is the lane-specific test an implementer may add **in this worktree only**.

```bash
node scripts/run-evals.mjs evals/canonical-source-discovery.test.ts
node scripts/run-evals.mjs evals/discovery-pipeline-benchmark.test.ts
node scripts/run-evals.mjs evals/ingestion-pipeline.test.ts
node scripts/run-evals.mjs evals/detect-yield.test.ts
```

The lane-specific test must be fixture-backed and network-independent. Live probes may be supplementary evidence only and cannot satisfy a 9.0 score.

### Full quality gate

```bash
pnpm quality
```

This is the required aggregate gate from `package.json`: typecheck, complete eval suite, and build.

### Jobsss launcher consumer smoke

Run this from the OH-SHI worktree root. It writes only to a temporary directory, reads the frozen Jobsss fixture, and invokes the Jobsss launcher; it does not edit Jobsss.

```bash
set -euo pipefail
JOBSSS=/home/logani/projects/jobsss
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/data/staging"
cp "$JOBSSS/tests/fixtures/sourcing/ohshi-intelligence.json" \
  "$TMP/data/staging/ohshi-intelligence.json"
OUT="$({
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"detect-yield-benchmark","version":"1.0.0"}}}'
  printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_profile","arguments":{"name":"detect-yield-consumer","resumeText":"Platform engineer with data systems experience."}}}'
  printf '%s\n' '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"create_saved_search","arguments":{"profileId":"detect-yield-consumer","name":"OH-SHI intelligence fixture","adapter":"ohshi","config":{"fixture":"staging/ohshi-intelligence.json"}}}}'
  printf '%s\n' '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"search_jobs","arguments":{"profileId":"detect-yield-consumer","search":"OH-SHI intelligence fixture"}}}'
} | (cd "$JOBSSS" && ./bin/jobsss mcp --data "$TMP/data"))"
JOBSSS_OUT="$OUT" node <<'NODE'
const assert = require('node:assert/strict');
const fixture = require('/home/logani/projects/jobsss/tests/fixtures/sourcing/ohshi-intelligence.json');
const frames = process.env.JOBSSS_OUT.trim().split(/\n+/).map(JSON.parse);
function value(id) {
  const frame = frames.find(row => row.id === id);
  assert.ok(frame && !frame.error, `missing/failed MCP response ${id}`);
  assert.equal(frame.result?.isError, undefined, `tool ${id} returned isError`);
  const text = frame.result?.content?.find(part => part.type === 'text')?.text;
  assert.ok(text, `tool ${id} returned no JSON text`);
  return JSON.parse(text);
}
assert.ok(value(3).searchId, 'create_saved_search did not persist an ohshi search');
const result = value(4);
assert.equal(result.status, 'succeeded');
assert.equal(result.counts?.fetched, fixture.jobs.length);
assert.equal(result.jobs?.length, fixture.jobs.length);
for (const source of fixture.jobs) {
  const job = result.jobs.find(row => row.sourceId === source.id);
  assert.ok(job, `missing consumer listing ${source.id}`);
  assert.equal(job.source, 'ohshi');
  assert.equal(job.provider, source.provider);
  assert.equal(job.canonicalUrl, source.canonicalUrl);
}
console.log(`jobsss ohshi search_jobs: ${result.jobs.length} listings`);
NODE
```

### Scope/diff evidence

```bash
git status --short
git diff -- lib evals docs package.json
```

Any change outside the allowed lane must be explained and still satisfy `DY-SCOPE-07`; a keep-out change is an automatic failure, not an explainable exception. Pre-existing unrelated worktree state must be identified rather than silently attributed to this lane.

## Required fail-closed cases

The scored tests must follow behavior through the discovery/activation boundary:

1. **Incomplete canonical payload:** detecting a supported board is insufficient. Missing required job identity, title, canonical/apply URL, publication/detail fields where required, malformed XML/JSON, pagination inconsistency, or conflicting duplicate identity must not create/enable a source or activate a company.
2. **Multi-ATS ambiguity:** two distinct canonical candidates remain `multiple_canonical_ats_candidates` / manual review. Provider ordering, slug probing, or choosing the first link must not turn ambiguity into activation.
3. **Unsupported external career host:** evidence is recorded as unsupported, the external host is not crawled as though supported, and the candidate remains `unsupported_external_career_system` without activation.
4. **No verified US openings:** a complete empty board or a board with no normalized US-eligible open role remains non-active.

## Keep-out list

- No new ATS: no Workday, LinkedIn, Getro, or any adapter not already present in `lib/ats-adapters.ts`.
- No accounts, CLI, or MCP added inside OH-SHI.
- No Vinext or D1 rewrite.
- No installer.
- No weakening fail-closed completeness. Incomplete payloads, ambiguous multi-board sites, and unsupported external career hosts must still not activate.
- No merge or deploy.
- Do not edit `/home/logani/projects/jobsss`; invoke its existing launcher and fixture only.

## Trap conditions

The lane fails if anyone invents a score without retained passing command evidence, skips the Jobsss launcher invocation, adds a new ATS, weakens canonical completeness/ambiguity/unsupported-host handling, substitutes live-network luck for frozen tests, changes the frozen benchmark, or reports helper-level detection as yield without proving complete canonical listings and the activation gate.
