/**
 * Free-check orchestrator: confirm recent raises and read public LinkedIn
 * headcount without paid APIs, record how reliable each method was, and fall
 * back to the paid route for single items only when its own switch is on.
 * IO (context reads, writes, paid calls) is injected so evals run offline.
 */
import type { ConfirmStatus } from "../raises";
import { checkNews, checkSec, checkSite, type FreeRaise, type SourceDeps, type SourceVerdict } from "./raise-sources";
import { RobotsDisallowed, type PageDriver } from "./driver";
import { Ledger, assessReliability, type LedgerRow, type MethodKey, type Reliability } from "./ledger";
import { readLinkedInCompany } from "./linkedin-public";
import { daysBetween } from "./match";

export type FreeCheckConfig = {
  maxRaises: number; maxHeadcount: number; minReliability: number; minAttempts: number;
  /** Younger raises that are not found yet stay unchecked and are retried next run. */
  notFoundAfterDays: number; windowDays: number; paidFallbackMax: number;
  linkedinEnabled: boolean; linkedinDelayMs: number;
};

const num = (value: string | undefined, fallback: number, min = 0) => {
  const parsed = Number(value);
  return value?.trim() && Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
};

export function freeCheckConfigFromEnv(env: Record<string, string | undefined>): FreeCheckConfig {
  return {
    maxRaises: Math.floor(num(env.FREE_CHECK_MAX_RAISES, 60)),
    maxHeadcount: Math.floor(num(env.FREE_CHECK_MAX_HEADCOUNT, 40)),
    minReliability: num(env.FREE_MIN_RELIABILITY, 0.5),
    minAttempts: Math.floor(num(env.FREE_MIN_ATTEMPTS, 10)),
    notFoundAfterDays: Math.floor(num(env.FREE_CHECK_NOT_FOUND_AFTER_DAYS, 14)),
    windowDays: Math.floor(num(env.FREE_CHECK_WINDOW_DAYS, 45, 1)),
    paidFallbackMax: Math.floor(num(env.FREE_PAID_FALLBACK_MAX, 10)),
    linkedinEnabled: env.FREE_CHECK_LINKEDIN?.trim().toLowerCase() !== "off",
    linkedinDelayMs: Math.floor(num(env.FREE_CHECK_LINKEDIN_DELAY_MS, 3000)),
  };
}

export type StoredRaise = FreeRaise & { confirmStatus: string | null; country: string | null };
export type CheckCompany = { name: string; domain: string; linkedinUrl: string | null; openJobCount: number };

export type PaidRaiseAnswer = { status: ConfirmStatus; note: string } | null;
export type PaidHeadcountAnswer = { employeeCount: number } | null;
/** Paid routes, supplied only when their env switch is on (otherwise null). Never auto-enabled here. */
export type PaidRoutes = {
  raise: ((raise: StoredRaise) => Promise<PaidRaiseAnswer>) | null;
  headcount: ((company: CheckCompany) => Promise<PaidHeadcountAnswer>) | null;
};

export type ConfirmationRecord = { id: string; confirmStatus: ConfirmStatus; confirmedBy: string; confirmedAt: string; evidenceUrl: string | null };
export type HeadcountRecord = { companyDomain: string; observedOn: string; employeeCount: number; source: string; sourceUrl: string };

export type RaiseLine = { raise: string; status: string; by: string | null; receipt: string | null; detail: string; paid: boolean };
export type HeadcountLine = { company: string; result: string; detail: string; paid: boolean };

export type FreeCheckResult = {
  confirmations: ConfirmationRecord[]; headcount: HeadcountRecord[]; ledger: LedgerRow[];
  raiseLines: RaiseLine[]; headcountLines: HeadcountLine[];
  reliability: Reliability[]; counts: Record<string, number>;
};

export type FreeCheckInput = {
  raises: StoredRaise[]; companies: CheckCompany[]; headcountSnappedThisMonth: Set<string>;
  history: LedgerRow[]; now: Date; config: FreeCheckConfig;
};

export type FreeCheckDeps = SourceDeps & { linkedinDriver?: PageDriver; paid: PaidRoutes };

/** Fallback policy: paid only per item, only when the free route could not answer, only when the paid switch is on, within the cap. */
export function shouldFallbackToPaid(args: { free: "confirmed" | "conflicting" | "not_found" | "unanswered"; ageDays: number; notFoundAfterDays: number; paidAvailable: boolean; paidUsed: number; paidMax: number }) {
  if (!args.paidAvailable || args.paidUsed >= args.paidMax) return false;
  if (args.free === "unanswered") return true;
  return args.free === "not_found" && args.ageDays >= args.notFoundAfterDays;
}

export function eligibleRaises(raises: StoredRaise[], now: Date, config: FreeCheckConfig) {
  const today = now.toISOString().slice(0, 10);
  return raises
    .filter((raise) => !raise.confirmStatus && raise.country !== "other" && daysBetween(raise.announcedOn, today) <= config.windowDays && Date.parse(`${raise.announcedOn}T00:00:00Z`) <= now.getTime())
    .sort((a, b) => b.announcedOn.localeCompare(a.announcedOn) || a.id.localeCompare(b.id))
    .slice(0, config.maxRaises);
}

/** Companies to read this run: have a LinkedIn page and an open role, no snapshot this month; rotated by day so failures do not block the queue. */
export function headcountTargets(companies: CheckCompany[], snapped: Set<string>, now: Date, config: FreeCheckConfig) {
  const queue = companies.filter((company) => company.linkedinUrl && company.openJobCount >= 1 && !snapped.has(company.domain))
    .sort((a, b) => b.openJobCount - a.openJobCount || a.domain.localeCompare(b.domain));
  if (!queue.length || config.maxHeadcount <= 0) return [];
  const start = (Math.floor(now.getTime() / 86_400_000) * config.maxHeadcount) % queue.length;
  return [...queue.slice(start), ...queue.slice(0, start)].slice(0, config.maxHeadcount);
}

export async function runFreeCheck(input: FreeCheckInput, deps: FreeCheckDeps): Promise<FreeCheckResult> {
  const { config, now } = input;
  const today = now.toISOString().slice(0, 10);
  const ledger = new Ledger();
  const result: FreeCheckResult = { confirmations: [], headcount: [], ledger: [], raiseLines: [], headcountLines: [], reliability: [], counts: {} };
  const count = (key: string) => { result.counts[key] = (result.counts[key] || 0) + 1; };
  let paidUsed = 0;

  for (const raise of eligibleRaises(input.raises, now, config)) {
    const verdicts: SourceVerdict[] = [];
    for (const check of [checkSec, checkNews, checkSite]) {
      const verdict = await check(raise, deps);
      ledger.record(verdict.method, verdict.outcome);
      verdicts.push(verdict);
      if (verdict.status === "confirmed") break;
    }
    const confirmed = verdicts.find((verdict) => verdict.status === "confirmed");
    const conflicting = verdicts.find((verdict) => verdict.status === "conflicting");
    const answered = verdicts.some((verdict) => verdict.outcome === "answered");
    const free = confirmed ? "confirmed" : conflicting ? "conflicting" : answered ? "not_found" : "unanswered";
    const label = `${raise.companyName} (${raise.roundType}${raise.amountUsd ? ` $${(raise.amountUsd / 1e6).toFixed(1)}M` : ""}, ${raise.announcedOn})`;
    const ageDays = daysBetween(raise.announcedOn, today);
    const winner = confirmed || conflicting;
    if (winner) {
      count(free);
      result.confirmations.push({ id: raise.id, confirmStatus: free as ConfirmStatus, confirmedBy: winner.by!, confirmedAt: today, evidenceUrl: winner.receipt });
      result.raiseLines.push({ raise: label, status: free, by: winner.by, receipt: winner.receipt, detail: winner.detail, paid: false });
      continue;
    }
    if (shouldFallbackToPaid({ free, ageDays, notFoundAfterDays: config.notFoundAfterDays, paidAvailable: Boolean(deps.paid.raise), paidUsed, paidMax: config.paidFallbackMax })) {
      paidUsed += 1;
      try {
        const paid = await deps.paid.raise!(raise);
        if (paid) {
          count(`paid_${paid.status}`);
          // The paid route stamps its own confirmed_by ("aviato") through its existing path.
          result.confirmations.push({ id: raise.id, confirmStatus: paid.status, confirmedBy: "aviato", confirmedAt: today, evidenceUrl: null });
          result.raiseLines.push({ raise: label, status: paid.status, by: "aviato", receipt: null, detail: paid.note, paid: true });
          continue;
        }
      } catch (error) {
        count("paid_error");
        result.raiseLines.push({ raise: label, status: "paid_error", by: "aviato", receipt: null, detail: (error as Error).message.slice(0, 160), paid: true });
        continue;
      }
    }
    if (free === "not_found" && ageDays >= config.notFoundAfterDays) {
      count("not_found");
      result.confirmations.push({ id: raise.id, confirmStatus: "not_found", confirmedBy: "free:none", confirmedAt: today, evidenceUrl: null });
      result.raiseLines.push({ raise: label, status: "not_found", by: "free:none", receipt: null, detail: verdicts.map((verdict) => `${verdict.method}: ${verdict.detail}`).join(" | ").slice(0, 300), paid: false });
    } else {
      count(free === "unanswered" ? "unanswered" : "retry_later");
      result.raiseLines.push({ raise: label, status: free === "unanswered" ? "unanswered (retry)" : "not found yet (retry)", by: null, receipt: null, detail: verdicts.map((verdict) => `${verdict.method}: ${verdict.detail}`).join(" | ").slice(0, 300), paid: false });
    }
  }

  const driver = deps.linkedinDriver || deps.driver;
  if (config.linkedinEnabled) {
    for (const company of headcountTargets(input.companies, input.headcountSnappedThisMonth, now, config)) {
      const method: MethodKey = "headcount:linkedin";
      let free: "exact" | "range" | "blocked" | "mismatch" | "none" | "error" = "error";
      let detail = "";
      try {
        const page = await driver.get(company.linkedinUrl!);
        const reading = readLinkedInCompany(page, company);
        free = reading.kind;
        if (reading.kind === "exact") {
          ledger.record(method, "answered");
          detail = reading.evidence;
          result.headcount.push({ companyDomain: company.domain, observedOn: today, employeeCount: reading.count, source: "free:linkedin-public", sourceUrl: company.linkedinUrl! });
          count("headcount_exact");
          result.headcountLines.push({ company: company.domain, result: `exact ${reading.count}`, detail, paid: false });
          await deps.sleep(config.linkedinDelayMs);
          continue;
        }
        if (reading.kind === "range") { ledger.record(method, "answered"); detail = `${reading.evidence} (range, not stored as a count)`; }
        else if (reading.kind === "blocked") { ledger.record(method, "blocked"); detail = reading.reason; }
        else if (reading.kind === "mismatch") { ledger.record(method, "error"); detail = reading.reason; }
        else { ledger.record(method, "error"); detail = "no employee count on the page"; }
      } catch (error) {
        ledger.record(method, error instanceof RobotsDisallowed ? "blocked" : "error");
        detail = (error as Error).message.slice(0, 160);
      }
      let paidDetail = "";
      if (deps.paid.headcount && paidUsed < config.paidFallbackMax) {
        paidUsed += 1;
        try {
          const paid = await deps.paid.headcount(company);
          if (paid) {
            result.headcount.push({ companyDomain: company.domain, observedOn: today, employeeCount: paid.employeeCount, source: "linkedin", sourceUrl: company.linkedinUrl! });
            count("headcount_paid");
            result.headcountLines.push({ company: company.domain, result: `paid exact ${paid.employeeCount}`, detail: `free: ${free} (${detail})`, paid: true });
            await deps.sleep(config.linkedinDelayMs);
            continue;
          }
          paidDetail = "; paid route returned nothing";
        } catch (error) { paidDetail = `; paid route failed: ${(error as Error).message.slice(0, 100)}`; }
      }
      count(`headcount_${free}`);
      result.headcountLines.push({ company: company.domain, result: free, detail: `${detail}${paidDetail}`, paid: false });
      await deps.sleep(config.linkedinDelayMs);
    }
  }

  result.ledger = ledger.list();
  result.reliability = assessReliability(input.history, result.ledger, config.minReliability, config.minAttempts);
  return result;
}
