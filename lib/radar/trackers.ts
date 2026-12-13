/**
 * The three trackers. All pure functions over stored facts, so every number a
 * person or agent sees can be recomputed and explained.
 *
 * Expected: when a company that raised will probably start posting, from how
 * long similar companies (same industry and round, then same round, then all)
 * took between announcing a raise and their first new posting. Sparse groups
 * are shrunk toward their parent group, and the stated priors fill in until
 * there is data. Priors are assumptions, labelled as such in the output.
 *
 * Predicted roles: the role mix similar companies opened in the 120 days after
 * a comparable raise.
 *
 * Ghost: neutral posting-health metrics with receipts, folded into one score.
 */
import type { Role } from "./roles";
import type { RoundType } from "./raises";
import { repostKey, type LinkedInRepost } from "./reposts";

const DAY = 86_400_000;

// ---------------------------------------------------------------- Expected

export type TimingObservation = { industry: string; roundType: RoundType; days: number };

/** Assumed days from announcement to first new posting (median, p25, p75). */
export const TIMING_PRIORS: Record<RoundType, [number, number, number]> = {
  pre_seed: [45, 18, 100],
  seed: [30, 12, 70],
  series_a: [21, 8, 50],
  series_b: [14, 5, 35],
  series_c: [10, 4, 28],
  series_d_plus: [10, 4, 28],
  growth: [7, 3, 21],
  ipo: [7, 3, 21],
  unknown: [30, 10, 75],
};

const SHRINK_K = 8;

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return NaN;
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

type Estimate = { median: number; p25: number; p75: number; n: number };

function blend(child: Estimate | null, parent: Estimate): Estimate {
  if (!child || child.n === 0) return parent;
  const weight = child.n / (child.n + SHRINK_K);
  // Blend in log space: waiting times are right-skewed.
  const mix = (a: number, b: number) => Math.exp(weight * Math.log(Math.max(1, a)) + (1 - weight) * Math.log(Math.max(1, b)));
  return { median: mix(child.median, parent.median), p25: mix(child.p25, parent.p25), p75: mix(child.p75, parent.p75), n: child.n };
}

function estimateOf(days: number[]): Estimate | null {
  if (!days.length) return null;
  const sorted = [...days].sort((a, b) => a - b);
  return { median: quantile(sorted, 0.5), p25: quantile(sorted, 0.25), p75: quantile(sorted, 0.75), n: sorted.length };
}

export type TimingModel = (industry: string, roundType: RoundType) => Estimate & { basis: string };

export function buildTimingModel(observations: TimingObservation[]): TimingModel {
  const clean = observations.filter((item) => Number.isFinite(item.days) && item.days >= 0 && item.days <= 365);
  const byRound = new Map<string, number[]>();
  const byCell = new Map<string, number[]>();
  for (const item of clean) {
    byRound.set(item.roundType, [...(byRound.get(item.roundType) || []), item.days]);
    const cell = `${item.industry.toLowerCase()}|${item.roundType}`;
    byCell.set(cell, [...(byCell.get(cell) || []), item.days]);
  }
  return (industry, roundType) => {
    const [median, p25, p75] = TIMING_PRIORS[roundType] || TIMING_PRIORS.unknown;
    const prior: Estimate = { median, p25, p75, n: 0 };
    const roundBase = blend(estimateOf(byRound.get(roundType) || []), prior);
    const cellData = estimateOf(byCell.get(`${industry.toLowerCase()}|${roundType}`) || []);
    const result = blend(cellData, roundBase);
    const roundN = byRound.get(roundType)?.length || 0;
    const basis = cellData && cellData.n >= 3
      ? `industry+round (n=${cellData.n})`
      : roundN >= 3 ? `round (n=${roundN})` : "prior (assumption)";
    return { ...result, n: cellData?.n || roundN, basis };
  };
}

export type ExpectedTracker = {
  status: "hiring" | "expected" | "quiet" | "no_recent_raise";
  raiseDate: string | null;
  roundType: RoundType | null;
  window: { start: string; likely: string; end: string } | null;
  basis: string;
  sampleSize: number;
  confidence: "low" | "medium" | "high";
};

export function expectedTracker(input: {
  raise: { announcedOn: string; roundType: RoundType } | null;
  industry: string;
  firstPostingAfterRaise: string | null;
  now: Date;
  model: TimingModel;
  maxRaiseAgeDays?: number;
}): ExpectedTracker {
  const { raise } = input;
  const empty = { window: null, basis: "", sampleSize: 0, confidence: "low" as const };
  if (!raise) return { status: "no_recent_raise", raiseDate: null, roundType: null, ...empty };
  const raisedAt = Date.parse(`${raise.announcedOn}T00:00:00Z`);
  if ((input.now.getTime() - raisedAt) / DAY > (input.maxRaiseAgeDays ?? 180)) {
    return { status: "no_recent_raise", raiseDate: raise.announcedOn, roundType: raise.roundType, ...empty };
  }
  const estimate = input.model(input.industry, raise.roundType);
  const at = (days: number) => new Date(raisedAt + Math.round(days) * DAY).toISOString().slice(0, 10);
  const window = { start: at(estimate.p25), likely: at(estimate.median), end: at(estimate.p75) };
  const confidence = estimate.n >= 20 ? "high" : estimate.n >= 5 ? "medium" : "low";
  const status = input.firstPostingAfterRaise ? "hiring"
    : input.now.toISOString().slice(0, 10) > window.end ? "quiet" : "expected";
  return { status, raiseDate: raise.announcedOn, roundType: raise.roundType, window, basis: estimate.basis, sampleSize: estimate.n, confidence };
}

// ----------------------------------------------------------- Predicted roles

export type RoleObservation = { industry: string; roundType: RoundType; role: Role };

export function predictRoles(observations: RoleObservation[], industry: string, roundType: RoundType, top = 3) {
  const levels: Array<[string, RoleObservation[]]> = [
    ["industry+round", observations.filter((item) => item.industry.toLowerCase() === industry.toLowerCase() && item.roundType === roundType)],
    ["round", observations.filter((item) => item.roundType === roundType)],
    ["all", observations],
  ];
  for (const [basis, rows] of levels) {
    if (rows.length < 10 && basis !== "all") continue;
    const counts = new Map<Role, number>();
    for (const row of rows) if (row.role !== "Other") counts.set(row.role, (counts.get(row.role) || 0) + 1);
    const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
    if (!total) continue;
    return {
      basis,
      sampleSize: rows.length,
      roles: [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, top)
        .map(([role, count]) => ({ role, share: Math.round((count / total) * 100) / 100 })),
    };
  }
  return { basis: "none", sampleSize: 0, roles: [] as Array<{ role: Role; share: number }> };
}

// ------------------------------------------------------------------- Ghost

export type GhostJob = {
  id: string;
  title: string;
  url: string;
  status: "open" | "closed";
  firstSeenAt: string;
  closedAt: string | null;
};

export type HeadcountPoint = { observedOn: string; employeeCount: number };

export type GhostReceipt = { metric: string; value: number | string; detail: string; examples?: string[]; items?: Array<Record<string, string | number | boolean | null>> };

export type GhostTracker = {
  score: number | null; // 0 = fresh, 100 = postings look inactive
  label: "fresh" | "mixed" | "stale-heavy" | "insufficient data";
  openJobs: number;
  receipts: GhostReceipt[];
};


export function ghostTracker(jobs: GhostJob[], headcount: HeadcountPoint[], now: Date, linkedinReposts: LinkedInRepost[] = []): GhostTracker {
  const open = jobs.filter((job) => job.status === "open");
  if (open.length < 3) {
    return { score: null, label: "insufficient data", openJobs: open.length, receipts: [{ metric: "open_jobs", value: open.length, detail: "Needs at least 3 open roles to score." }] };
  }
  const age = (job: GhostJob) => (now.getTime() - Date.parse(job.firstSeenAt)) / DAY;
  const over60 = open.filter((job) => age(job) > 60);
  const over90 = open.filter((job) => age(job) > 90);
  const share90 = over90.length / open.length;
  const share60 = over60.length / open.length;

  // Reposts: a role closed and an identically named role opened within 30 days, last 180 days.
  const reposted: string[] = [];
  const closed = jobs.filter((job) => job.status === "closed" && job.closedAt && now.getTime() - Date.parse(job.closedAt) < 180 * DAY);
  for (const job of jobs) {
    const prior = closed.find((old) => old.id !== job.id && repostKey(old.title) === repostKey(job.title) &&
      Date.parse(job.firstSeenAt) >= Date.parse(old.closedAt!) &&
      Date.parse(job.firstSeenAt) - Date.parse(old.closedAt!) <= 30 * DAY);
    if (prior) reposted.push(job.url);
  }
  // LinkedIn reposts ("Reposted N days ago" cards, or the same role under a new
  // LinkedIn job id). A role already counted as a board repost is not counted twice.
  const boardRepostKeys = new Set(jobs.filter((job) => reposted.includes(job.url)).map((job) => repostKey(job.title)));
  const liReposts = linkedinReposts.filter((item) => !boardRepostKeys.has(repostKey(item.title)));
  const repostRate = Math.min(1, (reposted.length + liReposts.length) / open.length);

  const newest = Math.max(...jobs.map((job) => Date.parse(job.firstSeenAt)));
  const daysSinceNewRole = Math.round((now.getTime() - newest) / DAY);

  const receipts: GhostReceipt[] = [
    { metric: "open_over_60_days", value: `${over60.length}/${open.length}`, detail: "Open roles first seen more than 60 days ago.", examples: over60.slice(0, 3).map((job) => job.url) },
    { metric: "open_over_90_days", value: `${over90.length}/${open.length}`, detail: "Open roles first seen more than 90 days ago.", examples: over90.slice(0, 3).map((job) => job.url) },
    { metric: "reposts_180_days", value: reposted.length, detail: "Roles closed and reopened under the same title within 30 days.", examples: reposted.slice(0, 3) },
    ...(liReposts.length ? [{
      metric: "linkedin_reposts_180_days", value: liReposts.length,
      detail: `Roles LinkedIn labelled Reposted, or seen under a new LinkedIn job id for the same title. ${liReposts.filter((item) => item.kind === "flagged" || item.alsoFlagged).length} carried LinkedIn's own Reposted label.`,
      examples: liReposts.slice(0, 3).map((item) => item.url),
      items: liReposts.slice(0, 5).map((item) => ({ kind: item.kind, title: item.title, job_id: item.jobId, url: item.url, first_seen: item.seenAt.slice(0, 10), posted_on: item.postedOn, previous_job_id: item.previousJobId ?? null, previous_url: item.previousUrl ?? null })),
    } as GhostReceipt] : []),
    { metric: "days_since_new_role", value: daysSinceNewRole, detail: "Days since the board last added a role." },
  ];

  let mismatch = 0;
  const points = [...headcount].sort((a, b) => a.observedOn.localeCompare(b.observedOn));
  if (points.length >= 2) {
    const first = points[0];
    const last = points[points.length - 1];
    const spanDays = (Date.parse(last.observedOn) - Date.parse(first.observedOn)) / DAY;
    if (spanDays >= 90 && last.employeeCount > 0) {
      const growth = (last.employeeCount - first.employeeCount) / Math.max(1, first.employeeCount);
      const openingsRatio = open.length / last.employeeCount;
      // Many openings relative to size while headcount is flat or shrinking.
      if (growth <= 0.02) mismatch = Math.min(1, openingsRatio / 0.25);
      receipts.push({
        metric: "headcount_vs_openings",
        value: `${first.employeeCount}→${last.employeeCount} over ${Math.round(spanDays)}d, ${open.length} open`,
        detail: "Headcount change against open roles. Flat headcount with many openings is a staleness signal, not proof.",
      });
    }
  }

  const raw = share90 * 35 + share60 * 10 + repostRate * 20 + mismatch * 25 + Math.min(1, Math.max(0, daysSinceNewRole - 30) / 120) * 10;
  const score = Math.round(Math.min(100, raw));
  const label = score >= 50 ? "stale-heavy" : score >= 25 ? "mixed" : "fresh";
  return { score, label, openJobs: open.length, receipts };
}
