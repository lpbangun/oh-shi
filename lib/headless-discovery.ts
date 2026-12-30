import {
  detectAtsCandidatesFromLinks,
  fetchCanonicalBoard,
  type AtsDetection,
} from "./ats-adapters";
import { activateDiscoveredCandidate, boardOwnedByOtherCompany, type Candidate } from "./discovery";
import { discoveryPermissionSql } from "./discovery-policy";
import { registrableDomain } from "./domain-registry";
import { ensureDatabase } from "./data";
import { HEADLESS_SCHEMA_STATEMENTS } from "./headless-schema-sql";
import { realDatabase } from "./watched-db";

export const HEADLESS_RECHECK_DAYS = 14;
export const HEADLESS_QUEUE_MAX = 500;
export const HEADLESS_RESULTS_MAX = 25;

const ready = new WeakSet<object>();
export async function ensureHeadlessSchema(db: D1Database) {
  if (ready.has(realDatabase(db))) return;
  await db.batch(HEADLESS_SCHEMA_STATEMENTS.map((statement) => db.prepare(statement)));
  ready.add(realDatabase(db));
}

export type HeadlessQueueItem = {
  domain: string;
  companyName: string;
  websiteUrl: string;
  careersUrl: string | null;
  lastAttemptedAt: string | null;
};

/**
 * Candidates whose last discovery run ended without a recognised board
 * (no_ats_detected / unsupported), oldest attempt first, skipping anything
 * rendered in the last HEADLESS_RECHECK_DAYS days.
 */
export async function headlessQueue(db: D1Database, limit: number, now = new Date()) {
  await ensureDatabase();
  await ensureHeadlessSchema(db);
  const cutoff = new Date(now.getTime() - HEADLESS_RECHECK_DAYS * 86_400_000).toISOString();
  const rows = await db.prepare(`SELECT q.normalized_domain as domain, q.company_name as companyName,
    q.website_url as websiteUrl, domains.careers_url as careersUrl, q.last_attempted_at as lastAttemptedAt
    FROM discovery_queue q
    LEFT JOIN startup_domains domains ON domains.canonical_domain=q.normalized_domain
    LEFT JOIN headless_discovery_attempts h ON h.domain=q.normalized_domain
    WHERE q.status IN ('needs_review','unsupported')
      AND q.last_outcome IN ('no_ats_detected','unsupported')
      AND (h.checked_at IS NULL OR h.checked_at < ?)
      AND ${discoveryPermissionSql("q")}
      AND NOT EXISTS (
        SELECT 1 FROM discovery_candidate_reviews active_review
        WHERE active_review.candidate_id=q.id
          AND active_review.status NOT IN ('rejected','activated'))
    ORDER BY COALESCE(q.last_attempted_at, '') ASC, q.id ASC
    LIMIT ?`)
    .bind(cutoff, Math.min(HEADLESS_QUEUE_MAX, Math.max(1, Math.floor(limit))))
    .all<HeadlessQueueItem>();
  return rows.results;
}

export type HeadlessResultInput = {
  domain: string;
  /** Board URLs the browser saw; the Worker re-derives the detections itself. */
  evidenceUrls: string[];
  structuredUrl: string | null;
  pages: string[];
  error: string | null;
};

type Outcome =
  | "no_candidate" | "no_board_found" | "ambiguous" | "activated"
  | "board_has_no_us_jobs" | "board_verification_failed"
  | "structured_unverified" | "board_owned_elsewhere" | "error";

const httpsUrls = (value: unknown, max: number) =>
  (Array.isArray(value) ? value : [])
    .filter((item): item is string => typeof item === "string" && item.length < 2_000)
    .filter((item) => { try { return new URL(item).protocol === "https:"; } catch { return false; } })
    .slice(0, max);

export function parseHeadlessResults(body: unknown): HeadlessResultInput[] | null {
  const list = body && typeof body === "object" ? (body as { results?: unknown }).results : null;
  if (!Array.isArray(list) || list.length > HEADLESS_RESULTS_MAX) return null;
  const out: HeadlessResultInput[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") return null;
    const raw = item as Record<string, unknown>;
    if (typeof raw.domain !== "string" || !/^[a-z0-9.-]{3,253}$/i.test(raw.domain)) return null;
    out.push({
      domain: raw.domain.toLowerCase(),
      evidenceUrls: httpsUrls(raw.evidenceUrls, 20),
      structuredUrl: httpsUrls([raw.structuredUrl], 1)[0] || null,
      pages: httpsUrls(raw.pages, 5),
      error: typeof raw.error === "string" ? raw.error.slice(0, 300) : null,
    });
  }
  return out;
}

async function record(db: D1Database, domain: string, now: string, outcome: Outcome, detail: object) {
  await db.prepare(`INSERT INTO headless_discovery_attempts (domain, checked_at, outcome, detail_json)
    VALUES (?, ?, ?, ?) ON CONFLICT(domain) DO UPDATE SET
    checked_at=excluded.checked_at, outcome=excluded.outcome, detail_json=excluded.detail_json`)
    .bind(domain, now, outcome, JSON.stringify(detail)).run();
}

/**
 * Evidence from the browser is never trusted: detections are recomputed from
 * the URLs, and a board is activated only after the Worker itself fetches a
 * complete validated payload with at least one US-eligible job.
 */
export async function applyHeadlessResult(
  db: D1Database,
  input: HeadlessResultInput,
  now: string,
  fetcher: typeof fetch = fetch
): Promise<Outcome> {
  const candidate = await db.prepare(`SELECT id, normalized_domain as normalizedDomain,
    company_name as companyName, website_url as websiteUrl, status,
    attempt_count as attemptCount FROM discovery_queue WHERE normalized_domain=?`)
    .bind(input.domain).first<Candidate>();
  if (!candidate) {
    await record(db, input.domain, now, "no_candidate", {});
    return "no_candidate";
  }
  const detail = { pages: input.pages, evidenceUrls: input.evidenceUrls, structuredUrl: input.structuredUrl };
  if (input.error && !input.evidenceUrls.length && !input.structuredUrl) {
    await record(db, input.domain, now, "error", { ...detail, error: input.error });
    return "error";
  }
  const detections: AtsDetection[] = detectAtsCandidatesFromLinks(input.evidenceUrls);
  if (detections.length > 1) {
    await record(db, input.domain, now, "ambiguous", { ...detail, detections });
    await db.prepare(`UPDATE discovery_queue SET last_outcome='ambiguous', last_error='multiple_canonical_ats_candidates',
      review_notes='Headless render found multiple boards; manual review required.' WHERE id=?`)
      .bind(candidate.id).run();
    return "ambiguous";
  }
  // A careers page without job software counts only on the company's own site.
  const ownPage = input.structuredUrl && registrableDomain(input.structuredUrl) === registrableDomain(candidate.websiteUrl);
  const found = detections[0] ||
    (input.structuredUrl && ownPage ? { provider: "structured" as const, boardId: input.structuredUrl, careersUrl: input.structuredUrl } : null);
  if (!found) {
    await record(db, input.domain, now, "no_board_found", detail);
    return "no_board_found";
  }
  try {
    const board = await fetchCanonicalBoard(found.provider, found.boardId, fetcher);
    if (!board.jobs.length) {
      await record(db, input.domain, now, "board_has_no_us_jobs", { ...detail, detection: found });
      await db.prepare(`UPDATE discovery_queue SET last_outcome='no_us_openings', last_error='no_verified_us_open_jobs',
        review_notes='Headless render found a canonical board with no US-eligible open roles.' WHERE id=?`)
        .bind(candidate.id).run();
      return "board_has_no_us_jobs";
    }
    const owner = await boardOwnedByOtherCompany(db, input.domain, found);
    if (owner) {
      await record(db, input.domain, now, "board_owned_elsewhere", { ...detail, detection: found, owner });
      return "board_owned_elsewhere";
    }
    await activateDiscoveredCandidate(candidate, found, now);
    await record(db, input.domain, now, "activated", { ...detail, detection: found, jobs: board.jobs.length });
    return "activated";
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    // JSON-LD that only exists after JS runs cannot be verified by the static
    // Worker fetch; keep it as evidence rather than publishing anything.
    const outcome: Outcome = found.provider === "structured" ? "structured_unverified" : "board_verification_failed";
    await record(db, input.domain, now, outcome, { ...detail, detection: found, error: message });
    return outcome;
  }
}
