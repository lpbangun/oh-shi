/**
 * Repost vs headcount check. Free: reads only our own job history (jobs are
 * never deleted, and every open/close is logged in `changes`) plus the
 * monthly headcount snapshots we already store.
 *
 * Two kinds of repost:
 * - new_id: a role closes, and a role with the same normalized title opens
 *   under a new posting id within `maxGapDays`.
 * - same_id_reopen: the same posting closes and comes back. Gaps under
 *   `blipDays` are treated as fetch noise, not reposts.
 *
 * A repost is not proof of a fake role: it can be a second hire or a failed
 * hire. The headcount trend is what separates "hiring a lot" from "reposting
 * while not growing". LinkedIn counts lag by 1–3 months and net out
 * attrition, so growth understates hires; verdicts are signals with receipts.
 */
import { isSingleRole } from "../posting-kind";


const DAY = 86_400_000;

export type RepostJob = {
  id: string;
  companyDomain: string;
  title: string;
  status: string;
  firstSeenAt: string;
  closedAt: string | null;
  url: string;
  location?: string | null;
};

export type JobEvent = { jobId: string; changeType: string; occurredAt: string };
export type HeadcountRow = { companyDomain: string; observedOn: string; employeeCount: number };

export type RepostFinding = {
  kind: "new_id" | "same_id_reopen";
  companyDomain: string;
  title: string;
  url: string;
  previousUrl: string;
  closedAt: string;
  reopenedAt: string;
  gapDays: number;
};

export type RepostOptions = { windowDays?: number; maxGapDays?: number; blipDays?: number; linkedin?: LinkedInRepostRow[] };

/** Rows of linkedin_postings (what the LinkedIn job: crawl saw). */
export type LinkedInRepostRow = {
  jobId: string;
  companyDomain: string;
  title: string;
  location?: string | null;
  url: string;
  postedOn: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** LinkedIn's own "Reposted N days ago" label, when the card carried it. */
  reposted?: boolean | number | null;
};

export type LinkedInRepost = {
  /** flagged: LinkedIn labelled the card Reposted. new_id: our history shows the same role under a new job id. */
  kind: "flagged" | "new_id";
  companyDomain: string;
  title: string;
  jobId: string;
  url: string;
  seenAt: string;
  postedOn: string | null;
  previousJobId?: string;
  previousUrl?: string;
  /** Days between the earlier posting last being seen and this one first appearing; negative = earlier one was still listed. */
  gapDays?: number;
  alsoFlagged?: boolean;
};

export type CompanyRepostCheck = {
  companyDomain: string;
  openPostings: number;
  distinctOpenRoles: number;
  reposts: number;
  /** LinkedIn-style reposts (flagged "Reposted" cards plus same role under a new LinkedIn job id). Counted in the verdict on top of `reposts`. */
  linkedinReposts: number;
  linkedinExamples: LinkedInRepost[];
  sameIdReopens: number;
  fetchBlips: number;
  closedInSpan: number | null;
  headcount: { first: number; last: number; spanDays: number; growthPct: number } | null;
  verdict: "reposting_while_flat" | "many_openings_while_flat" | "consistent" | "needs_headcount" | "too_few_roles";
  receipts: string[];
  examples: RepostFinding[];
};

const CITY = /\b(remote|hybrid|on-?site|in office|usa?|united states|canada|americas|north america|nyc|new york|sf|san francisco|bay area|los angeles|seattle|austin|boston|chicago|denver|miami|atlanta|toronto|vancouver|montreal)\b|,/i;
const STATE = /\b(AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|ON|BC|QC|AB)\b/;
const PLACE = { test: (text: string) => CITY.test(text) || STATE.test(text) };

/**
 * Keeps seniority and team (a Senior role closing and a Staff role opening is
 * not a repost; "Engineer (Backend)" and "(Frontend)" stay apart). Drops a
 * bracketed or dashed tail only when it looks like a place.
 */
export function repostKey(wholeTitle: string) {
  const title = wholeTitle.slice(0, 500);
  return title
    .replace(/\(([^)]*)\)|\[([^\]]*)\]/g, (match, a, b) => (PLACE.test(a ?? b ?? "") && (a ?? b ?? "").split(/\s+/).length <= 4 ? " " : match))
    .replace(/\s[-–—|]\s(.*)$/, (match, tail) => (PLACE.test(tail) && tail.split(/\s+/).length <= 4 ? " " : match))
    .toLowerCase()
    .replace(/\b(remote|hybrid|on-?site)\b/g, " ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const isOpen = (status: string) => status === "open" || status === "verified_open";
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY;

export function findReposts(allJobs: RepostJob[], events: JobEvent[], now: Date, options: RepostOptions = {}) {
  // "General application" and talent pools are reposted on purpose: never a repost finding.
  const jobs = allJobs.filter((job) => isSingleRole(job.title));
  const windowDays = options.windowDays ?? 180;
  const maxGapDays = options.maxGapDays ?? 45;
  const blipDays = options.blipDays ?? 2;
  const since = now.getTime() - windowDays * DAY;
  const findings: RepostFinding[] = [];
  let blips = 0;
  const blipsByCompany = new Map<string, number>();

  // new_id: pair each closed posting with at most one later posting of the same role.
  const groups = new Map<string, RepostJob[]>();
  for (const job of jobs) {
    const key = `${job.companyDomain}\u0000${repostKey(job.title)}`;
    if (!repostKey(job.title)) continue;
    const list = groups.get(key) || [];
    list.push(job);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const closed = list.filter((job) => job.closedAt && Date.parse(job.closedAt) >= since)
      .sort((a, b) => a.closedAt!.localeCompare(b.closedAt!));
    const used = new Set<string>();
    const later = [...list].sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt));
    for (const old of closed) {
      const next = later.find((job) => job.id !== old.id && !used.has(job.id) &&
        days(old.closedAt!, job.firstSeenAt) >= 0 && days(old.closedAt!, job.firstSeenAt) <= maxGapDays);
      if (!next) continue;
      used.add(next.id);
      findings.push({
        kind: "new_id", companyDomain: old.companyDomain, title: next.title, url: next.url, previousUrl: old.url,
        closedAt: old.closedAt!, reopenedAt: next.firstSeenAt, gapDays: Math.round(days(old.closedAt!, next.firstSeenAt)),
      });
    }
  }

  // same_id_reopen: closed then opened again for the same posting id.
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const eventsById = new Map<string, JobEvent[]>();
  for (const event of events) {
    if (event.changeType !== "job_opened" && event.changeType !== "job_closed") continue;
    const list = eventsById.get(event.jobId) || [];
    list.push(event);
    eventsById.set(event.jobId, list);
  }
  for (const [jobId, list] of eventsById) {
    const job = byId.get(jobId);
    if (!job) continue;
    list.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    let lastClose: string | null = null;
    for (const event of list) {
      if (event.changeType === "job_closed") { lastClose = event.occurredAt; continue; }
      if (!lastClose) continue;
      const gap = days(lastClose, event.occurredAt);
      if (Date.parse(event.occurredAt) >= since) {
        if (gap < blipDays) {
          blips += 1;
          blipsByCompany.set(job.companyDomain, (blipsByCompany.get(job.companyDomain) || 0) + 1);
        } else {
          findings.push({
            kind: "same_id_reopen", companyDomain: job.companyDomain, title: job.title, url: job.url, previousUrl: job.url,
            closedAt: lastClose, reopenedAt: event.occurredAt, gapDays: Math.round(gap),
          });
        }
      }
      lastClose = null;
    }
  }
  return { findings, blips, blipsByCompany };
}

const placeKey = (location: string | null | undefined) => (location || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * LinkedIn reposts. Two sources:
 * - flagged: the card said "Reposted N days ago" (stored as reposted=1).
 * - new_id: same company and same normalized title (and same location when both
 *   are known, so one role open in three offices is not a repost) appears under
 *   a new job id within `maxGapDays` after an earlier id was last seen, or while
 *   it is still listed. Each earlier id pairs with at most one later id.
 * LinkedIn is crawled every few weeks, so "last seen" is coarse.
 */
export function findLinkedInReposts(allRows: LinkedInRepostRow[], now: Date, options: RepostOptions = {}): LinkedInRepost[] {
  const rows = allRows.filter((row) => isSingleRole(row.title));
  const windowDays = options.windowDays ?? 180;
  const maxGapDays = options.maxGapDays ?? 45;
  const since = now.getTime() - windowDays * DAY;
  const out: LinkedInRepost[] = [];
  const pairedLater = new Set<string>();
  const groups = new Map<string, LinkedInRepostRow[]>();
  for (const row of rows) {
    const key = repostKey(row.title);
    if (!key) continue;
    const id = `${row.companyDomain}\u0000${key}`;
    groups.set(id, [...(groups.get(id) || []), row]);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt));
    const used = new Set<string>();
    for (const later of sorted) {
      if (Date.parse(later.firstSeenAt) < since) continue;
      const earlier = sorted.find((old) => old.jobId !== later.jobId && !used.has(old.jobId) && old.firstSeenAt < later.firstSeenAt &&
        (!placeKey(old.location) || !placeKey(later.location) || placeKey(old.location) === placeKey(later.location)) &&
        days(old.lastSeenAt, later.firstSeenAt) <= maxGapDays);
      if (!earlier) continue;
      used.add(earlier.jobId);
      pairedLater.add(later.jobId);
      out.push({
        kind: "new_id", companyDomain: later.companyDomain, title: later.title, jobId: later.jobId, url: later.url,
        seenAt: later.firstSeenAt, postedOn: later.postedOn, previousJobId: earlier.jobId, previousUrl: earlier.url,
        gapDays: Math.round(days(earlier.lastSeenAt, later.firstSeenAt)), alsoFlagged: Boolean(later.reposted),
      });
    }
  }
  for (const row of rows) {
    if (!row.reposted || pairedLater.has(row.jobId) || Date.parse(row.firstSeenAt) < since) continue;
    out.push({ kind: "flagged", companyDomain: row.companyDomain, title: row.title, jobId: row.jobId, url: row.url, seenAt: row.firstSeenAt, postedOn: row.postedOn });
  }
  return out.sort((a, b) => b.seenAt.localeCompare(a.seenAt));
}

export function checkCompany(input: {
  companyDomain: string;
  jobs: RepostJob[];
  findings: RepostFinding[];
  blips: number;
  headcount: HeadcountRow[];
  linkedinReposts?: LinkedInRepost[];
  now: Date;
}): CompanyRepostCheck {
  const open = input.jobs.filter((job) => isOpen(job.status) && isSingleRole(job.title));
  const distinctOpenRoles = new Set(open.map((job) => repostKey(job.title))).size;
  const reposts = input.findings.length;
  const totalReposts = reposts + (input.linkedinReposts?.length || 0);
  const sameIdReopens = input.findings.filter((item) => item.kind === "same_id_reopen").length;
  const receipts: string[] = [];
  if (open.length !== distinctOpenRoles) {
    receipts.push(`${open.length} open postings are ${distinctOpenRoles} distinct roles (same title in several locations counted once).`);
  }
  if (reposts) receipts.push(`${reposts} repost${reposts === 1 ? "" : "s"} in 180 days (${sameIdReopens} same posting reopened).`);
  const linkedin = input.linkedinReposts || [];
  if (linkedin.length) {
    const flagged = linkedin.filter((item) => item.kind === "flagged" || item.alsoFlagged).length;
    receipts.push(`${linkedin.length} LinkedIn repost${linkedin.length === 1 ? "" : "s"} in 180 days (${flagged} labelled "Reposted" by LinkedIn).`);
    for (const item of linkedin.slice(0, 3)) {
      receipts.push(`LinkedIn: "${item.title}" job ${item.jobId} first seen ${item.seenAt.slice(0, 10)}${item.previousJobId ? `, same role as job ${item.previousJobId} (${item.gapDays !== undefined && item.gapDays < 0 ? "still listed" : `${item.gapDays}d after last seen`})` : ""} ${item.url}`);
    }
  }
  if (input.blips) receipts.push(`${input.blips} close-and-reopen blips under 2 days ignored as fetch noise.`);

  const year = input.now.getTime() - 365 * DAY;
  const points = input.headcount.filter((row) => Date.parse(row.observedOn) >= year && row.employeeCount > 0)
    .sort((a, b) => a.observedOn.localeCompare(b.observedOn));
  let headcount: CompanyRepostCheck["headcount"] = null;
  let closedInSpan: number | null = null;
  if (points.length >= 2) {
    const first = points[0];
    const last = points[points.length - 1];
    const spanDays = Math.round(days(first.observedOn, last.observedOn));
    if (spanDays >= 60) {
      const growthPct = Math.round(((last.employeeCount - first.employeeCount) / first.employeeCount) * 1000) / 10;
      headcount = { first: first.employeeCount, last: last.employeeCount, spanDays, growthPct };
      const start = Date.parse(first.observedOn);
      const end = Date.parse(last.observedOn) + DAY;
      closedInSpan = input.jobs.filter((job) => job.closedAt && Date.parse(job.closedAt) >= start && Date.parse(job.closedAt) < end).length;
      const added = last.employeeCount - first.employeeCount;
      receipts.push(`LinkedIn headcount ${first.employeeCount}→${last.employeeCount} (${growthPct >= 0 ? "+" : ""}${growthPct}%) over ${spanDays} days; ${closedInSpan} roles closed in that span.`);
      if (closedInSpan > 0 && added < closedInSpan) {
        receipts.push(`Net +${Math.max(0, added)} people against ${closedInSpan} closed roles. Attrition and the 1–3 month LinkedIn lag explain part of any gap.`);
      }
    }
  }

  let verdict: CompanyRepostCheck["verdict"];
  if (open.length < 3 && totalReposts < 2) verdict = "too_few_roles";
  else if (!headcount) verdict = "needs_headcount";
  else if (totalReposts >= 2 && headcount.growthPct <= 2) verdict = "reposting_while_flat";
  else if (distinctOpenRoles / headcount.last >= 0.15 && headcount.growthPct <= 2) verdict = "many_openings_while_flat";
  else verdict = "consistent";

  return {
    companyDomain: input.companyDomain, openPostings: open.length, distinctOpenRoles, reposts, sameIdReopens,
    linkedinReposts: linkedin.length, linkedinExamples: linkedin.slice(0, 3),
    fetchBlips: input.blips, closedInSpan, headcount, verdict, receipts, examples: input.findings.slice(0, 3),
  };
}

export function repostReport(jobs: RepostJob[], events: JobEvent[], headcount: HeadcountRow[], now: Date, options: RepostOptions = {}) {
  const { findings, blips, blipsByCompany } = findReposts(jobs, events, now, options);
  const linkedinFindings = findLinkedInReposts(options.linkedin || [], now, options);
  const linkedinByCompany = new Map<string, LinkedInRepost[]>();
  for (const item of linkedinFindings) linkedinByCompany.set(item.companyDomain, [...(linkedinByCompany.get(item.companyDomain) || []), item]);
  const jobsByCompany = new Map<string, RepostJob[]>();
  for (const job of jobs) {
    const list = jobsByCompany.get(job.companyDomain) || [];
    list.push(job);
    jobsByCompany.set(job.companyDomain, list);
  }
  for (const domain of linkedinByCompany.keys()) if (!jobsByCompany.has(domain)) jobsByCompany.set(domain, []);
  const findingsByCompany = new Map<string, RepostFinding[]>();
  for (const finding of findings) {
    const list = findingsByCompany.get(finding.companyDomain) || [];
    list.push(finding);
    findingsByCompany.set(finding.companyDomain, list);
  }
  const headcountByCompany = new Map<string, HeadcountRow[]>();
  for (const row of headcount) {
    const list = headcountByCompany.get(row.companyDomain) || [];
    list.push(row);
    headcountByCompany.set(row.companyDomain, list);
  }
  const companies = [...jobsByCompany.entries()].map(([domain, list]) => checkCompany({
    companyDomain: domain, jobs: list, findings: findingsByCompany.get(domain) || [],
    blips: blipsByCompany.get(domain) || 0, headcount: headcountByCompany.get(domain) || [],
    linkedinReposts: linkedinByCompany.get(domain) || [], now,
  }));
  const rank: Record<CompanyRepostCheck["verdict"], number> = {
    reposting_while_flat: 0, many_openings_while_flat: 1, needs_headcount: 2, consistent: 3, too_few_roles: 4,
  };
  companies.sort((a, b) => rank[a.verdict] - rank[b.verdict] || b.reposts + b.linkedinReposts - a.reposts - a.linkedinReposts || b.openPostings - a.openPostings);
  const verdicts: Record<string, number> = {};
  for (const company of companies) verdicts[company.verdict] = (verdicts[company.verdict] || 0) + 1;
  return {
    generatedAt: now.toISOString(),
    totals: {
      companies: companies.length, reposts: findings.length,
      newIdReposts: findings.filter((item) => item.kind === "new_id").length,
      sameIdReopens: findings.filter((item) => item.kind === "same_id_reopen").length,
      linkedinReposts: linkedinFindings.length,
      linkedinFlagged: linkedinFindings.filter((item) => item.kind === "flagged" || item.alsoFlagged).length,
      fetchBlips: blips, withHeadcount: companies.filter((item) => item.headcount).length, verdicts,
    },
    companies,
  };
}

export function renderRepostReport(report: ReturnType<typeof repostReport>, limit = 25) {
  const t = report.totals;
  const lines = [
    "## Repost vs headcount check",
    "",
    `${t.companies} companies, ${t.reposts} reposts in 180 days (${t.newIdReposts} new posting id, ${t.sameIdReopens} same posting reopened), ${t.fetchBlips} fetch blips ignored. LinkedIn reposts: ${t.linkedinReposts} (${t.linkedinFlagged} labelled "Reposted"). Headcount trend available for ${t.withHeadcount}.`,
    "",
    `Verdicts: ${Object.entries(t.verdicts).map(([key, value]) => `${key} ${value}`).join(", ")}`,
    "",
    "A repost is a signal, not proof: it can be a second hire or a failed hire. Hand-check the flagged rows.",
    "",
    "| Company | Verdict | Open (distinct) | Reposts | Headcount | Example |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of report.companies.filter((item) => item.verdict !== "too_few_roles").slice(0, limit)) {
    const hc = row.headcount ? `${row.headcount.first}→${row.headcount.last} (${row.headcount.growthPct}%, ${row.headcount.spanDays}d)` : "none";
    const li = row.linkedinExamples[0];
    const example = row.examples[0] ? `[${row.examples[0].title.replace(/\|/g, "/")}](${row.examples[0].url}) after ${row.examples[0].gapDays}d`
      : li ? `LinkedIn [${li.title.replace(/\|/g, "/")}](${li.url}) ${li.seenAt.slice(0, 10)}` : "";
    lines.push(`| ${row.companyDomain} | ${row.verdict} | ${row.openPostings} (${row.distinctOpenRoles}) | ${row.reposts} + ${row.linkedinReposts} | ${hc} | ${example} |`);
  }
  return lines.join("\n");
}
