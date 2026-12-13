/**
 * Optional paid confirmation of raises found by the free sources (Form D, news
 * RSS, X). OFF unless AVIATO_CONFIRM=on. Aviato is never a discovery source and
 * never gates a raise: it lags the news, so "not found" keeps the raise as is.
 *
 * Endpoint aviato.companies.funding_rounds (GET, website=<domain>, perPage=5,
 * page=0, $0.01 per success) returns {fundingRounds:[{announcedOn, moneyRaised, stage, name}]}.
 *
 * Outcomes:
 * - confirmed: a round within +-45 days of the raise, with the same stage
 *   (both known, ours not inferred) or an amount within 25%.
 * - conflicting: a round in that window, but neither matches. Our amount and
 *   round are replaced by Aviato's and the change is flagged in the run report.
 * - not_found: no round in the window. The raise stays.
 */
import { roundTypeFromText, type ConfirmStatus, type RaiseRecord, type RoundType } from "./raises";
import { tregCall, TregBudgetExceeded, type TregDeps } from "./treg";

export const AVIATO_ENDPOINT = "aviato.companies.funding_rounds";
const DAY = 86_400_000;
const WINDOW_DAYS = 45;

export type AviatoRound = { announcedOn: string; amountUsd: number | null; round: RoundType; name: string };

export type AviatoConfig = { enabled: boolean; maxPerRun: number };

export function aviatoConfigFromEnv(env: Record<string, string | undefined>): AviatoConfig {
  const max = Math.floor(Number(env.AVIATO_MAX_PER_RUN));
  return { enabled: env.AVIATO_CONFIRM?.trim().toLowerCase() === "on", maxPerRun: Number.isFinite(max) && max >= 0 && env.AVIATO_MAX_PER_RUN?.trim() ? max : 10 };
}

export function parseFundingRounds(payload: unknown): AviatoRound[] {
  const rows = (payload as { fundingRounds?: Array<Record<string, unknown>> })?.fundingRounds;
  if (!Array.isArray(rows)) return [];
  const out: AviatoRound[] = [];
  for (const row of rows) {
    const day = typeof row.announcedOn === "string" ? row.announcedOn.slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(`${day}T00:00:00Z`))) continue;
    const money = Number(row.moneyRaised);
    const stage = typeof row.stage === "string" ? row.stage : "";
    out.push({
      announcedOn: day,
      amountUsd: Number.isFinite(money) && money > 0 ? Math.round(money) : null,
      round: roundTypeFromText(stage.replace(/_/g, " ")),
      name: typeof row.name === "string" ? row.name : "",
    });
  }
  return out;
}

const gapDays = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;
const amountClose = (a: number | null, b: number | null) => Boolean(a && b && Math.abs(a - b) / Math.max(a, b) <= 0.25);

export type Confirmation = { status: ConfirmStatus; matched: AviatoRound | null; corrections: string[]; patch: Partial<RaiseRecord> };

export function confirmAgainstRounds(raise: RaiseRecord, rounds: AviatoRound[]): Confirmation {
  const near = rounds.filter((round) => gapDays(round.announcedOn, raise.announcedOn) <= WINDOW_DAYS)
    .sort((a, b) => gapDays(a.announcedOn, raise.announcedOn) - gapDays(b.announcedOn, raise.announcedOn));
  if (!near.length) return { status: "not_found", matched: null, corrections: [], patch: {} };
  const ourStageKnown = raise.roundType !== "unknown" && !raise.roundInferred;
  const agrees = (round: AviatoRound) => (ourStageKnown && round.round !== "unknown" && round.round === raise.roundType) || amountClose(raise.amountUsd, round.amountUsd);
  const match = near.find(agrees);
  if (match) {
    // Fill gaps only: an unknown or inferred round, a missing amount.
    const patch: Partial<RaiseRecord> = {};
    const corrections: string[] = [];
    if (!ourStageKnown && match.round !== "unknown") { patch.roundType = match.round; patch.roundInferred = false; corrections.push(`round ${raise.roundType}${raise.roundInferred ? " (inferred)" : ""} -> ${match.round}`); }
    if (!raise.amountUsd && match.amountUsd) { patch.amountUsd = match.amountUsd; corrections.push(`amount unknown -> $${(match.amountUsd / 1e6).toFixed(1)}M`); }
    return { status: "confirmed", matched: match, corrections, patch };
  }
  const best = near[0];
  const patch: Partial<RaiseRecord> = {};
  const corrections: string[] = [];
  if (best.round !== "unknown" && best.round !== raise.roundType) { patch.roundType = best.round; patch.roundInferred = false; corrections.push(`round ${raise.roundType} -> ${best.round}`); }
  if (best.amountUsd && best.amountUsd !== raise.amountUsd) { patch.amountUsd = best.amountUsd; corrections.push(`amount ${raise.amountUsd ? `$${(raise.amountUsd / 1e6).toFixed(1)}M` : "unknown"} -> $${(best.amountUsd / 1e6).toFixed(1)}M`); }
  return { status: "conflicting", matched: best, corrections, patch };
}

export type AviatoReport = { enabled: boolean; eligible: number; checked: number; confirmed: number; conflicting: number; notFound: number; corrected: string[]; skippedByCap: number; errors: number };

export type StoredRaiseRef = { companyDomain: string | null; announcedOn: string; confirmStatus?: string | null };

/** Eligible: free-source raise with a resolved domain that no stored, already-checked raise covers. */
export function eligibleForConfirm(raises: RaiseRecord[], stored: StoredRaiseRef[]) {
  const checked = stored.filter((row) => row.companyDomain && row.confirmStatus);
  return raises.filter((raise) => raise.companyDomain && !raise.confirmStatus && !checked.some((row) =>
    row.companyDomain === raise.companyDomain && gapDays(row.announcedOn, raise.announcedOn) <= WINDOW_DAYS));
}

/**
 * Confirms up to `config.maxPerRun` new raises. Mutates the raises it checks
 * (confirm fields, and amount/round on conflict). Stops on the Treg monthly cap.
 */
export async function confirmRaises(raises: RaiseRecord[], stored: StoredRaiseRef[], config: AviatoConfig, treg: (() => TregDeps) | null, now: Date): Promise<AviatoReport> {
  const report: AviatoReport = { enabled: config.enabled, eligible: 0, checked: 0, confirmed: 0, conflicting: 0, notFound: 0, corrected: [], skippedByCap: 0, errors: 0 };
  if (!config.enabled || !treg) return report;
  const eligible = eligibleForConfirm(raises, stored);
  // One call per company: a raise covered by an earlier pick in this batch is skipped.
  const picked: RaiseRecord[] = [];
  for (const raise of eligible) if (!picked.some((item) => item.companyDomain === raise.companyDomain)) picked.push(raise);
  report.eligible = picked.length;
  const deps = treg();
  let consecutiveErrors = 0;
  for (const raise of picked) {
    if (report.checked >= config.maxPerRun) { report.skippedByCap = picked.length - report.checked; break; }
    try {
      const { data } = await tregCall(AVIATO_ENDPOINT, { method: "GET", query: { website: raise.companyDomain!, perPage: 5, page: 0 } }, deps);
      consecutiveErrors = 0;
      report.checked += 1;
      const result = confirmAgainstRounds(raise, parseFundingRounds(data));
      Object.assign(raise, result.patch, { confirmedBy: "aviato", confirmedAt: now.toISOString().slice(0, 10), confirmStatus: result.status });
      if (result.status === "confirmed") report.confirmed += 1;
      else if (result.status === "not_found") report.notFound += 1;
      else {
        report.conflicting += 1;
        report.corrected.push(`${raise.companyName} (${raise.companyDomain}): ${result.corrections.join(", ") || "no field changed"}; Aviato round ${result.matched?.announcedOn} ${result.matched?.round}`);
      }
    } catch (error) {
      if (error instanceof TregBudgetExceeded) { report.skippedByCap = picked.length - report.checked; break; }
      report.errors += 1;
      consecutiveErrors += 1;
      if (consecutiveErrors >= 3) break; // endpoint down: stop spending attempts
    }
  }
  return report;
}
