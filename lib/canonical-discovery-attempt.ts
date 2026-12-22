import {
  CanonicalHttpError,
  fetchCanonicalBoard,
  fetchYcBoard,
  type AtsDetection,
  type NormalizedJob,
} from "./ats-adapters";
import { probeAtsBySlug } from "./ats-slug-probe";
import { probeCanonicalSource } from "./canonical-source-discovery";
import { isValidYcSlug, ycJobsUrl } from "./yc-jobs";
import {
  discoveryActivationDueAt,
  discoveryRetryAt,
  isTransientDiscoveryError,
} from "./discovery-policy";

export const WEBSITE_ROBOTS_BLOCKED = "robots_policy_disallows_all_website_probes";

export type DiscoveryCandidateInput = {
  websiteUrl: string;
  normalizedDomain: string;
  companyName: string;
};

export type CanonicalDiscoveryAttempt = {
  detection: AtsDetection | null;
  lastError: string | null;
  lastOutcome:
    | "ambiguous"
    | "canonical_fetch_failed"
    | "canonical_source_found"
    | "no_ats_detected"
    | "no_us_openings"
    | "probe_blocked"
    | "probe_failed"
    | "unsupported"
    | "activated"
    | null;
  queueStatus:
    | "discovered"
    | "needs_review"
    | "unsupported"
    | "canonical_source_found"
    | "active";
  reviewNotes: string;
  nextAttemptAt: string | null;
  jobs: NormalizedJob[];
  boardDetected: boolean;
  activatedEligible: boolean;
  retryable: boolean;
  requestedHosts: string[];
};

export async function resolveCanonicalSourceResult(
  candidate: DiscoveryCandidateInput,
  fetcher: typeof fetch,
  extraSlugs: string[] = [],
  ycSlugs: string[] = []
): Promise<{
  detection: AtsDetection | null;
  outcome: "ambiguous" | "no_ats_detected" | "unsupported" | null;
  requestedHosts: string[];
}> {
  const requestedHosts = new Set<string>();
  const recordingFetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    try {
      requestedHosts.add(new URL(String(input)).hostname.toLowerCase());
    } catch {
      // Ignore malformed recorder input.
    }
    return fetcher(input, init);
  }) as typeof fetch;
  const probe = await probeCanonicalSource(candidate.websiteUrl, {
    fetcher: recordingFetcher,
  });
  if (probe.detection) {
    return { detection: probe.detection, outcome: null, requestedHosts: [...requestedHosts] };
  }
  if (probe.detectionStatus === "ambiguous") {
    return { detection: null, outcome: "ambiguous", requestedHosts: [...requestedHosts] };
  }
  const slugMatch = await probeAtsBySlug(
    candidate.normalizedDomain,
    candidate.companyName,
    // Worker first pass: domain-label slugs only, inside a subrequest budget.
    // Alias slugs, HN, rendering and paid indexes run in the Actions second
    // pass (scripts/sources/deep-discover.ts).
    { fetcher: recordingFetcher, extraSlugs, aliases: false, maxRequests: 24 }
  );
  if (!slugMatch || slugMatch.provider === "manual") {
    // YC-directory companies: when no other board exists, the YC jobs page
    // (Work at a Startup) is the candidate source. Require at least one parsed
    // job so an empty or unreachable page does not displace "no ATS detected".
    for (const slug of ycSlugs) {
      if (!isValidYcSlug(slug)) continue;
      try {
        const board = await fetchYcBoard(slug.toLowerCase(), recordingFetcher);
        if (board.jobs.length) {
          return {
            detection: { provider: "yc", boardId: slug.toLowerCase(), careersUrl: ycJobsUrl(slug.toLowerCase()) },
            outcome: null,
            requestedHosts: [...requestedHosts],
          };
        }
      } catch {
        // Missing, blocked, or unparseable YC page is just "no candidate".
      }
    }
    const allWebsiteFetchesBlocked = probe.pages.length > 0 && probe.pages.every(
      (page) => page.status === "robots_or_network_error"
    );
    if (allWebsiteFetchesBlocked) {
      const robotsBlocked = probe.pages.every((page) =>
        /robots_policy_disallows_discovery/i.test(page.error || "")
      );
      if (robotsBlocked) throw new Error(WEBSITE_ROBOTS_BLOCKED);
      throw new TypeError("website_probe_network_failure");
    }
    if (probe.externalCareerLinks.length > 0) {
      return {
        detection: null,
        outcome: "unsupported",
        requestedHosts: [...requestedHosts],
      };
    }
    return {
      detection: null,
      outcome: "no_ats_detected",
      requestedHosts: [...requestedHosts],
    };
  }
  return {
    detection: {
      provider: slugMatch.provider,
      boardId: slugMatch.boardId,
      careersUrl: slugMatch.careersUrl,
    },
    outcome: null,
    requestedHosts: [...requestedHosts],
  };
}

export async function classifyCanonicalDiscoveryAttempt(
  candidate: DiscoveryCandidateInput,
  fetcher: typeof fetch,
  options: {
    extraSlugs?: string[];
    ycSlugs?: string[];
    allowActivation?: boolean;
    now?: string;
    attemptCount?: number;
  } = {}
): Promise<CanonicalDiscoveryAttempt> {
  const now = options.now || new Date().toISOString();
  const attemptCount = options.attemptCount || 1;
  const allowActivation = options.allowActivation !== false;
  let resolution: Awaited<ReturnType<typeof resolveCanonicalSourceResult>>;
  try {
    resolution = await resolveCanonicalSourceResult(
      candidate,
      fetcher,
      options.extraSlugs || [],
      options.ycSlugs || []
    );
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    // Only a refusal that covered every page of the employer's own website
    // counts as blocked; robots redirects or ATS-host refusals stay retryable.
    const blocked = message === WEBSITE_ROBOTS_BLOCKED;
    const retryable = !blocked && isTransientDiscoveryError(error);
    return {
      detection: null,
      lastError: message,
      lastOutcome: blocked ? "probe_blocked" : "probe_failed",
      queueStatus: retryable ? "discovered" : "needs_review",
      reviewNotes: retryable
        ? "Transient board-discovery failure; retry deferred with exponential backoff."
        : "Automatic board discovery was blocked or failed non-transiently; manual review required.",
      nextAttemptAt: retryable ? discoveryRetryAt(now, attemptCount) : null,
      jobs: [],
      boardDetected: false,
      activatedEligible: false,
      retryable,
      requestedHosts: [],
    };
  }
  const detection = resolution.detection;
  if (!detection) {
    const lastError = resolution.outcome === "ambiguous"
      ? "multiple_canonical_ats_candidates"
      : resolution.outcome === "unsupported"
        ? "unsupported_external_career_system"
        : "canonical_ats_not_detected";
    return {
      detection: null,
      lastError,
      lastOutcome: resolution.outcome,
      queueStatus: resolution.outcome === "unsupported" ? "unsupported" : "needs_review",
      reviewNotes: resolution.outcome === "ambiguous"
        ? "Official website advertised multiple canonical boards; manual review is required."
        : resolution.outcome === "unsupported"
          ? "Official website linked to an external career system without a supported canonical adapter."
          : "Official website checked; no supported public ATS or actionable first-party career page was detected.",
      nextAttemptAt: null,
      jobs: [],
      boardDetected: false,
      activatedEligible: false,
      retryable: false,
      requestedHosts: resolution.requestedHosts,
    };
  }
  try {
    const canonical = await fetchCanonicalBoard(detection.provider, detection.boardId, fetcher);
    if (!canonical.jobs.length) {
      return {
        detection,
        lastError: "no_verified_us_open_jobs",
        lastOutcome: "no_us_openings",
        queueStatus: "needs_review",
        reviewNotes: "Canonical board fetched successfully but had no US-eligible open roles.",
        nextAttemptAt: null,
        jobs: [],
        boardDetected: true,
        activatedEligible: false,
        retryable: false,
        requestedHosts: resolution.requestedHosts,
      };
    }
    if (!allowActivation) {
      return {
        detection,
        lastError: null,
        lastOutcome: "canonical_source_found",
        queueStatus: "canonical_source_found",
        reviewNotes: "Canonical source verified; queued for a later activation slot.",
        nextAttemptAt: discoveryActivationDueAt(now),
        jobs: canonical.jobs,
        boardDetected: true,
        activatedEligible: true,
        retryable: false,
        requestedHosts: resolution.requestedHosts,
      };
    }
    return {
      detection,
      lastError: null,
      lastOutcome: "activated",
      queueStatus: "active",
      reviewNotes: "Canonical source verified with US-eligible open jobs.",
      nextAttemptAt: null,
      jobs: canonical.jobs,
      boardDetected: true,
      activatedEligible: true,
      retryable: false,
      requestedHosts: resolution.requestedHosts,
    };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const retryable = isTransientDiscoveryError(error);
    const retryAfter = error instanceof CanonicalHttpError ? error.retryAfterMs : null;
    return {
      detection,
      lastError: message,
      lastOutcome: "canonical_fetch_failed",
      queueStatus: retryable ? "discovered" : "needs_review",
      reviewNotes: retryable
        ? "Transient canonical verification failure; retry deferred with exponential backoff."
        : "ATS detected but canonical verification failed non-transiently; manual review required.",
      nextAttemptAt: retryable ? discoveryRetryAt(now, attemptCount, retryAfter) : null,
      jobs: [],
      boardDetected: true,
      activatedEligible: false,
      retryable,
      requestedHosts: resolution.requestedHosts,
    };
  }
}
