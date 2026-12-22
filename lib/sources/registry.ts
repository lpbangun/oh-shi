/**
 * Source registry: the ordered list of ways OH SHI can find a company's job
 * board, from free and exact to paid and fuzzy.
 *
 * Every adapter does one thing: given a company, return *evidence URLs* (board
 * links, API calls, careers pages). Adapters never publish anything. The runner
 * turns evidence into a detection with the same detector the Worker uses, then
 * verifies it by fetching the board's public feed. The Worker re-derives and
 * re-verifies again on ingest (api/internal/discovery/headless-results), so an
 * adapter that goes wrong can waste requests but cannot put a wrong board live.
 *
 * Adding a source = add one adapter object (and a canary) to ADAPTERS. Turning
 * one off = SOURCE_ADAPTERS_OFF=id. Paid adapters only run with SOURCE_PAID=1
 * and stop at SOURCE_BUDGET_USD per run.
 */
import type { TregDeps } from "../radar/treg";
import {
  CanonicalHttpError,
  detectAtsCandidatesFromLinks,
  fetchCanonicalBoard,
  type AtsDetection,
} from "../ats-adapters";
import { boardUrlsFromRequest } from "../headless-detect";

export const SOURCE_REGISTRY_VERSION = "1.0";

export type CompanyIdentity = {
  name: string;
  /** Registrable domain, e.g. acme.com */
  domain: string;
  websiteUrl: string;
  careersUrl?: string | null;
  /** YC directory slug when known (yc-oss or startup_domain_evidence). */
  ycSlug?: string | null;
};

export type AdapterFinding = {
  evidenceUrls: string[];
  /** A first-party page whose JobPosting JSON-LD lists jobs. */
  structuredUrl?: string | null;
  /** Short human-readable note for run logs (what was tried, why empty). */
  note?: string;
  costUsd: number;
  requests: number;
};

export type SourceContext = {
  fetcher: typeof fetch;
  env: Record<string, string | undefined>;
  /** Shared per-run spend meter for paid adapters. */
  spend: { usd: number; capUsd: number };
  /** Treg client deps (config + spend ledger). Paid Treg finders make no call without them. */
  treg?: TregDeps | null;
};

export type SourceAdapter = {
  id: string;
  version: string;
  /** What it does, in a phrase, for health and coverage reports. */
  label: string;
  tier: "free" | "paid";
  /** Expected cost per company in USD (0 for free). Shown before paid runs. */
  estCostUsd: number;
  /** "node" adapters need a browser or Node APIs and never run in the Worker. */
  runtime: "any" | "node";
  /** Extra on/off switch: the adapter runs only when this env variable is "1". */
  switchEnv?: string;
  appliesTo?: (company: CompanyIdentity) => boolean;
  find: (company: CompanyIdentity, context: SourceContext) => Promise<AdapterFinding>;
  /**
   * Companies known to be findable through this adapter. Health passes when any
   * one of them yields a verified board with at least one job. Edit
   * lib/sources/canaries.ts when a canary stops hiring.
   */
  canaries: CompanyIdentity[];
};

export type VerifiedBoard = AtsDetection & { jobs: number };

export type AdapterRun = {
  adapter: string;
  ms: number;
  costUsd: number;
  requests: number;
  evidence: string[];
  detections: AtsDetection[];
  verified: VerifiedBoard | null;
  structuredUrl: string | null;
  note: string;
  error: string | null;
};

export type ResolveResult = {
  company: CompanyIdentity;
  /** First adapter (in registry order) that produced a verified board. */
  foundBy: string | null;
  board: VerifiedBoard | null;
  /** Evidence to hand the Worker: the verified board first, then the rest. */
  evidenceUrls: string[];
  structuredUrl: string | null;
  runs: AdapterRun[];
};

const GENERIC_BOARD_IDS = new Set(["api", "embed", "static", "assets", "widget", "v0", "v1", "v2", "jobs", "careers"]);

export function detectionsFromEvidence(urls: string[]) {
  return detectAtsCandidatesFromLinks(urls.flatMap(boardUrlsFromRequest))
    .filter((detection) => !GENERIC_BOARD_IDS.has(detection.boardId.toLowerCase()));
}

/**
 * ycombinator.com rate-limits bursts. All YC page fetches in one process share
 * one pacer: 0.8 s apart normally. Each 429 doubles the gap (max 8 s) and
 * pauses every YC fetch for the Retry-After time (min 20 s); each success
 * shrinks the gap again. Five tries per page before the error is reported.
 */
export const YC_PACE = { baseMs: 800, maxMs: 8_000, pauseMs: 20_000, tries: 5 };
let ycGapMs = YC_PACE.baseMs;
let ycNextAt = 0;

async function paceYc() {
  const wait = Math.max(0, ycNextAt - Date.now());
  ycNextAt = Math.max(Date.now(), ycNextAt) + ycGapMs;
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
}

function ycRateLimited(retryAfterMs: number | null | undefined) {
  ycGapMs = Math.min(YC_PACE.maxMs, ycGapMs * 2);
  ycNextAt = Math.max(ycNextAt, Date.now() + Math.max(YC_PACE.pauseMs, retryAfterMs ?? 0));
}

function ycSucceeded() {
  ycGapMs = Math.max(YC_PACE.baseMs, Math.round(ycGapMs * 0.8));
}

/** Test hook: reset the shared YC pacer. */
export function resetYcPacer() {
  ycGapMs = YC_PACE.baseMs;
  ycNextAt = 0;
}

async function fetchWithRetry(detection: AtsDetection, fetcher: typeof fetch) {
  const yc = detection.provider === "yc";
  const tries = yc ? YC_PACE.tries : 3;
  for (let attempt = 1; ; attempt += 1) {
    if (yc) await paceYc();
    try {
      const board = await fetchCanonicalBoard(detection.provider, detection.boardId, fetcher);
      if (yc) ycSucceeded();
      return board;
    } catch (error) {
      const status = error instanceof CanonicalHttpError ? error.status : 0;
      const retryable = status === 429 || status >= 500;
      if (!retryable || attempt >= tries) throw error;
      const retryAfterMs = (error as CanonicalHttpError).retryAfterMs;
      if (yc && status === 429) {
        ycRateLimited(retryAfterMs);
        continue; // the shared pacer now holds every YC fetch back
      }
      const waitMs = Math.min(15_000, retryAfterMs ?? 2_000 * attempt);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** True when a run failed only because a board feed answered 429 (worth a later, slower retry). */
export function failedOnRateLimit(result: ResolveResult) {
  return !result.board && !result.structuredUrl &&
    result.runs.some((run) => / HTTP 429\b/.test(`${run.error || ""} ${run.note || ""}`) ||
      (run.adapter === "yc-jobs" && /timed out/.test(run.error || "")));
}

/** Fetch each detected board's public feed; the first with jobs wins. */
export async function verifyDetections(
  detections: AtsDetection[],
  fetcher: typeof fetch
): Promise<{ board: VerifiedBoard | null; error: string | null }> {
  let lastError: string | null = null;
  for (const detection of detections.slice(0, 4)) {
    try {
      const board = await fetchWithRetry(detection, fetcher);
      if (board.jobs.length) return { board: { ...detection, jobs: board.jobs.length }, error: null };
      lastError = `${detection.provider}:${detection.boardId} has no US-eligible jobs`;
    } catch (error) {
      lastError = error instanceof CanonicalHttpError
        ? `${detection.provider}:${detection.boardId} HTTP ${error.status}`
        : `${detection.provider}:${detection.boardId} ${(error as Error).message}`.slice(0, 200);
    }
  }
  return { board: null, error: lastError };
}

export function enabledAdapters(all: SourceAdapter[], env: Record<string, string | undefined>, runtime: "any" | "node") {
  const list = (value: string | undefined) =>
    (value || "").split(",").map((item) => item.trim()).filter(Boolean);
  const only = list(env.SOURCE_ADAPTERS);
  const off = new Set(list(env.SOURCE_ADAPTERS_OFF));
  const paid = env.SOURCE_PAID === "1";
  const ordered = only.length
    ? only.map((id) => all.find((adapter) => adapter.id === id)).filter((item): item is SourceAdapter => Boolean(item))
    : all;
  return ordered.filter((adapter) =>
    !off.has(adapter.id) &&
    (adapter.tier === "free" || paid) &&
    (!adapter.switchEnv || env[adapter.switchEnv] === "1") &&
    (runtime === "node" || adapter.runtime === "any"));
}

/**
 * Run adapters in order. mode "first" stops at the first verified board (bulk
 * discovery); "all" runs every adapter so coverage reports can say which
 * sources overlap and which one alone found a company.
 */
export async function resolveCompany(
  company: CompanyIdentity,
  adapters: SourceAdapter[],
  context: SourceContext,
  mode: "first" | "all" = "first"
): Promise<ResolveResult> {
  const result: ResolveResult = {
    company, foundBy: null, board: null, evidenceUrls: [], structuredUrl: null, runs: [],
  };
  for (const adapter of adapters) {
    if (adapter.appliesTo && !adapter.appliesTo(company)) continue;
    if (adapter.tier === "paid" && context.spend.usd + adapter.estCostUsd > context.spend.capUsd) {
      result.runs.push({
        adapter: adapter.id, ms: 0, costUsd: 0, requests: 0, evidence: [], detections: [],
        verified: null, structuredUrl: null, note: "skipped: run budget reached", error: null,
      });
      continue;
    }
    const started = Date.now();
    const run: AdapterRun = {
      adapter: adapter.id, ms: 0, costUsd: 0, requests: 0, evidence: [], detections: [],
      verified: null, structuredUrl: null, note: "", error: null,
    };
    try {
      const limitMs = Number(context.env.SOURCE_ADAPTER_TIMEOUT_MS) || 90_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finding = await Promise.race([
        adapter.find(company, context),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`adapter timed out after ${limitMs} ms`)), limitMs);
        }),
      ]).finally(() => clearTimeout(timer));
      run.costUsd = finding.costUsd;
      run.requests = finding.requests;
      context.spend.usd += finding.costUsd;
      run.evidence = [...new Set(finding.evidenceUrls)].slice(0, 40);
      run.structuredUrl = finding.structuredUrl || null;
      run.note = finding.note || "";
      run.detections = detectionsFromEvidence(run.evidence);
      if (run.detections.length) {
        const verified = await verifyDetections(run.detections, context.fetcher);
        run.verified = verified.board;
        if (!verified.board && verified.error) run.note = [run.note, verified.error].filter(Boolean).join("; ");
      }
    } catch (error) {
      run.error = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    }
    run.ms = Date.now() - started;
    result.runs.push(run);
    if (run.verified && !result.board) {
      result.board = run.verified;
      result.foundBy = adapter.id;
    }
    if (run.structuredUrl && !result.structuredUrl) result.structuredUrl = run.structuredUrl;
    if (result.board && mode === "first") break;
  }
  const evidence = result.runs.flatMap((run) => run.detections.map((detection) => detection.careersUrl));
  result.evidenceUrls = [...new Set([...(result.board ? [result.board.careersUrl] : []), ...evidence])].slice(0, 20);
  return result;
}

/** Health: each adapter must still turn at least one canary into a live board. */
export async function checkAdapterHealth(adapter: SourceAdapter, context: SourceContext) {
  const tried: Array<{ canary: string; ok: boolean; detail: string; ms: number }> = [];
  for (const canary of adapter.canaries) {
    const started = Date.now();
    const result = await resolveCompany(canary, [adapter], context, "first");
    const run = result.runs[0];
    const ok = Boolean(result.board);
    tried.push({
      canary: canary.domain,
      ok,
      ms: Date.now() - started,
      detail: ok
        ? `${result.board!.provider}:${result.board!.boardId} (${result.board!.jobs} jobs)`
        : run?.error || run?.note || (run ? `evidence=${run.evidence.length}` : "not applicable"),
    });
    if (ok) break;
  }
  return { adapter: adapter.id, ok: tried.some((item) => item.ok), tried };
}
