import { env } from "cloudflare:workers";
import { refreshCanonicalBoards } from "@/lib/refresh";
import { tidyPeople } from "@/lib/people/tidy";
import { mailWhenGitHubIsSilent } from "@/lib/silence-mail";
import { forgetOldRefreshRuns, recordTimerRun } from "@/lib/pipeline-status";
import { indexJobVectors, meaningModel } from "@/lib/meaning-search";
import { runDiscovery } from "@/lib/discovery";
import { parseDiscoveryLimit } from "@/lib/discovery-policy";
import {
  claimRefreshRun,
  completeRefreshRun,
  getCoverageMetrics,
  readRefreshRun,
} from "@/lib/data";
import { attemptWithFallback } from "@/lib/ingestion-core";
import {
  refreshEnvelope,
  refreshPreflight,
} from "@/lib/refresh-contract";
import {
  executeRefreshOnce,
  phaseRefreshRunKey,
  validRunKey,
  type StoredRefreshResponse,
} from "@/lib/refresh-idempotency";

export const dynamic = "force-dynamic";

function emptyDiscovery(completedAt: string) {
  return {
    run_id: "discovery_not_run",
    completed_at: completedAt,
    overall_status: "not_run" as const,
    source_counts: {
      configured: 0, fetched: 0, manual: 0, blocked: 0,
      failed: 0, completed: 0, reconciled: true,
    },
    receipts: [],
    candidates_discovered: 0,
    candidates_processed: 0,
    canonical_boards_detected: 0,
    companies_activated: 0,
    failed_sources: [],
    failed_candidates: [],
    blocked_sources: [],
  };
}

function emptyCanonical(refreshedAt: string) {
  return {
    run_id: "canonical_not_run",
    refreshed_at: refreshedAt,
    boards: 0,
    successful_sources: 0,
    failed_sources: 0,
    quarantined_sources: 0,
    partial_success: false,
    verified: 0,
    opened: 0,
    closed: 0,
    scored: 0,
    success_ratio: 0,
    required_success_ratio: 0.5,
    overall_status: "not_run" as const,
    sources: [],
  };
}

async function discoveryWithFallback(
  options: { processLimit?: number; skipInvestorSources?: boolean } = {}
) {
  return attemptWithFallback(
    () => runDiscovery(options),
    (error) => {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      return {
        run_id: "discovery_failed",
        completed_at: new Date().toISOString(),
        overall_status: "failed" as const,
        source_counts: {
          configured: 1, fetched: 0, manual: 0, blocked: 0,
          failed: 1, completed: 0, reconciled: true,
        },
        receipts: [{
          source_id: "discovery-run",
          access_mode: "internal",
          status: "failed" as const,
          fetched: false,
          discovered_count: 0,
          error: message,
        }],
        candidates_discovered: 0,
        candidates_processed: 0,
        canonical_boards_detected: 0,
        companies_activated: 0,
        failed_sources: [{ id: "discovery-run", error: message }],
        failed_candidates: [],
        blocked_sources: [],
      };
    }
  );
}

function authenticate(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  if (!runtime.INGEST_TOKEN) {
    return Response.json({ error: "Refresh is not configured." }, { status: 503 });
  }
  const supplied = request.headers.get("authorization");
  if (supplied !== `Bearer ${runtime.INGEST_TOKEN}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }
  return null;
}

export function GET(request: Request) {
  const denied = authenticate(request);
  if (denied) return denied;
  return Response.json(refreshPreflight(), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const denied = authenticate(request);
  if (denied) return denied;
  const phase = new URL(request.url).searchParams.get("phase");
  if (phase !== "discovery" && phase !== "canonical") {
    return Response.json(
      { error: "Refresh phase must be discovery or canonical." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  const params = new URL(request.url).searchParams;
  const limit = parseDiscoveryLimit(params.get("limit"));
  if (limit !== null && (phase !== "discovery" || Number.isNaN(limit))) {
    return Response.json(
      { error: "limit must be an integer from 1 to 40 and applies to the discovery phase." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  const skipInvestorSources = params.get("sources") === "skip";
  // The totals read about 200,000 rows. "skip": the caller does not use them (the Worker's timer).
  // "recent": a copy of some minutes is enough (the second and later calls of one GitHub run).
  const wantedCoverage = params.get("coverage");
  const readCoverage = async () => wantedCoverage === "skip" ? null
    : getCoverageMetrics(wantedCoverage === "recent" ? undefined : new Date());
  const runKey = request.headers.get("idempotency-key")?.trim() || "";
  if (!validRunKey(runKey)) {
    return Response.json(
      { error: "A valid Idempotency-Key header is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const store = {
    claim: (key: string) => claimRefreshRun(key, new Date().toISOString()),
    read: (key: string) => readRefreshRun<unknown>(key),
    complete: (
      key: string,
      response: StoredRefreshResponse<unknown>
    ) => completeRefreshRun(key, response),
  };

  try {
    const storageKey = await phaseRefreshRunKey(runKey, phase);
    const execution = await executeRefreshOnce(storageKey, store, async () => {
      if (phase === "discovery") {
        const discovery = await discoveryWithFallback({
          processLimit: limit ?? undefined,
          skipInvestorSources,
        });
        if (discovery.overall_status !== "failed") await recordTimerRun(env.DB, runKey, discovery.completed_at);
        const coverage = await readCoverage();
        return {
          completed: true,
          // Discovery failure is reported in the receipt but must not prevent
          // the independent canonical phase from verifying known boards.
          httpStatus: 200,
          body: refreshEnvelope({
            runKey,
            canonical: emptyCanonical(discovery.completed_at),
            discovery,
            coverage,
          }),
        };
      }

      try {
        const canonical = await refreshCanonicalBoards();
        await recordTimerRun(env.DB, runKey, canonical.refreshed_at);
        await mailWhenGitHubIsSilent(env, canonical.refreshed_at).catch((error) => console.error("The alarm email was not sent.", error));
        await forgetOldRefreshRuns(env.DB, canonical.refreshed_at).catch((error) => console.error("Old refresh runs were not deleted.", error));
        const model = meaningModel(env);
        if (model) {
          // Search by words still works for a job that is not read yet.
          await indexJobVectors(env.DB, model, 200).catch((error) => console.error("Job vectors failed.", error));
        }
        await tidyPeople(env.DB).catch((error) => console.error("Old personal data was not deleted.", error));
        const coverage = await readCoverage();
        const discovery = emptyDiscovery(canonical.refreshed_at);
        const body = refreshEnvelope({ runKey, canonical, discovery, coverage });
        return {
          completed: true,
          httpStatus: canonical.overall_status === "failed" ? 502 : 200,
          body,
        };
      } catch (error) {
        return {
          completed: true,
          httpStatus: 502,
          body: {
            contract_version: refreshPreflight().contract_version,
            deployed_sha: refreshPreflight().deployed_sha,
            run_key: runKey,
            error: error instanceof Error ? error.message : "Refresh failed.",
          },
        };
      }
    });
    if (execution.kind === "duplicate_in_progress") {
      return Response.json(
        { error: "This refresh run is already in progress.", run_key: runKey },
        {
          status: 409,
          headers: { "Cache-Control": "no-store", "Retry-After": "15" },
        }
      );
    }
    return Response.json(execution.response.body, {
      status: execution.response.httpStatus,
      headers: {
        "Cache-Control": "no-store",
        "Idempotency-Replayed": execution.kind === "replayed" ? "true" : "false",
      },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Refresh failed." },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}
