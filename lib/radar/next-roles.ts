/**
 * Next roles: which roles a company will most probably post in the next 30
 * days, each with a percentage that we tested against past data.
 *
 * The model is a small logistic regression over facts from the company's own
 * job board. scripts/radar/next-role-fit.ts pulls the public data, tests the
 * model on past dates and writes next-roles-params.ts. Only Ashby boards are
 * used, because the test used only those: their publish dates are first publish
 * dates for every posting that we stored. Pure, so the runner, the fit script
 * and the evals share it.
 */
import { isSingleRole } from "../posting-kind";
import { NEXT_ROLE_PARAMS } from "./next-roles-params";

const DAY = 86_400_000;
export const HORIZON_DAYS = 30;

/** Order matters: the first rule that matches a title wins. */
const ROLE_RULES: Array<[string, string, RegExp]> = [
  ["Chief of staff", "admin", /chief of staff/i],
  ["Executive assistant / office", "admin", /executive assistant|\boffice\b|administrative|receptionist|\bEA\b/i],
  ["Recruiting / people", "admin", /recruit|talent|\bpeople\b|\bhr\b|human resources/i],
  ["Solutions / forward-deployed", "gtm", /forward.?deployed|(solutions?|sales|field|deployment|implementation|customer|support|partner) (engineer|architect|consultant|strategist)|solution architect|pre.?sales/i],
  ["SDR / BDR", "gtm", /\b(sdr|bdr|xdr)s?\b|sales development|business development rep|account development|sales representative/i],
  ["Customer success / support", "gtm", /implementation (manager|specialist|lead)/i],
  ["Sales leader", "gtm", /(head|vp|vice president|director|chief)\b.*\b(sales|revenue|gtm|go.to.market)|\bcro\b/i],
  ["Account executive / sales", "gtm", /account executive|\bae\b|account manage|sales manager|\bsales\b|founding gtm|\bgtm\b(?!.*(engineer|market|recruit))|account director/i],
  ["Partnerships", "gtm", /partner|business development|alliances/i],
  ["Customer success / support", "gtm", /customer success|customer experience|\bcx\b|onboarding|implementation|support|renewals|customer (value|operations|education)|\bcsm\b/i],
  ["Marketing", "gtm", /market(ing|er)\b|growth|content|\bbrand\b|communit|communications|\bpr\b|social media|copywriter|demand gen|events?\b|paid media|\bseo\b|video/i],
  ["Finance", "admin", /financ|accountant|accounting|controller|\bcfo\b|fp&a|\btax\b|payroll|treasury|billing|accounts (payable|receivable)/i],
  ["Legal / compliance", "admin", /legal|counsel|attorney|paralegal|compliance|\brisk\b|\baml\b|regulatory/i],
  ["Product designer", "product", /design(er| lead| manager|)\b(?!.*engineer)|\bux\b/i],
  ["Product manager", "product", /product (manager|owner|lead|operations|management)|head of product|\bpm\b|director.*product/i],
  ["Engineering manager", "engineering", /(engineering|software|eng) (manager|lead|director)|(head|vp|director),? (of )?engineering|\bcto\b|manager,? .*engineering/i],
  ["Hardware / manufacturing", "engineering", /hardware|electrical|mechanical|firmware|embedded|robotic|manufactur|avionics|technician|machinist|aerospace|assembl|welder|propulsion|\brf\b/i],
  ["ML / research", "engineering", /machine learning|\bml\b|research|\bai\b.*(engineer|scientist)|applied (ai|scien)|scientist/i],
  ["Data / analytics", "product", /\bdata\b|analytics|analyst/i],
  ["Security", "engineering", /security/i],
  ["Software engineer", "engineering", /engineer|developer|programmer|member of technical staff|\bswe\b|\bsre\b|devops|infrastructure|full.?stack|back.?end|front.?end/i],
  ["Operations", "admin", /operations|\bops\b|program manager|project|strategy|generalist|logistics|supply chain|procurement|coordinator|specialist|associate/i],
];
export const NEXT_ROLES = [...new Set(ROLE_RULES.map(([role]) => role))];
const FAMILY = new Map(ROLE_RULES.map(([role, family]) => [role, family]));

/** Pages that collect resumes and do not describe one job. */
const NOT_A_JOB = /talent (community|pool|network|pipeline)|(general|open|speculative|spontaneous) application|future (opportunit|opening|role)|don'?t see (a|your|the)|looking for another|join our (team|talent)|expression of interest/i;

export function nextRoleOf(title: string): string | null {
  if (NOT_A_JOB.test(title) || !isSingleRole(title)) return null;
  return ROLE_RULES.find(([, , pattern]) => pattern.test(title))?.[0] ?? null;
}

export type NextRoleJob = { id: string; title: string; publishedAt: string | null; closedAt: string | null; summary?: string | null };
type DatedJob = { role: string; titleKey: string; published: number; closed: number | null };

const isTestedBoard = (job: NextRoleJob) => job.id.startsWith("job_ashby_");

export function datedJobs(jobs: NextRoleJob[]): DatedJob[] {
  return jobs.flatMap((job) => {
    const published = Date.parse(job.publishedAt || "");
    const role = nextRoleOf(job.title);
    if (!isTestedBoard(job) || !Number.isFinite(published) || !role) return [];
    const closed = job.closedAt ? Date.parse(job.closedAt) : null;
    // One job in five cities is one title.
    const titleKey = job.title.toLowerCase().replace(/\s*[-–(,|].*$/, "").trim();
    return [{ role, titleKey, published, closed }];
  });
}

export type RoleSector = "ai_dev" | "fintech" | "health_bio" | "other" | "unknown";
const SECTOR_WORDS: Array<[RoleSector, RegExp]> = [
  ["ai_dev", /\b(ai|artificial intelligence|llm|machine learning|developer|devtools?|infrastructure|agents?)\b/g],
  ["fintech", /\b(fintech|payments?|banking|lending|insurance|financial|accounting|tax)\b/g],
  ["health_bio", /\b(health|clinical|medical|biotech|therapeut|patients?|pharma)\b/g],
];

/** A coarse sector: the stored one when it is clear, else the words in the first three job summaries. */
export function roleSector(storedSector: string, jobs: NextRoleJob[]): RoleSector {
  if (storedSector === "Financial Technology") return "fintech";
  if (/^(Healthcare|Biotechnology & Life Sciences)$/.test(storedSector)) return "health_bio";
  if (/^(Artificial Intelligence|Developer Tools|Cybersecurity|Enterprise Software)$/.test(storedSector)) return "ai_dev";
  const text = [...jobs].sort((a, b) => a.id < b.id ? -1 : 1).slice(0, 3).map((job) => job.summary || "").join(" ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<[^>]*>/g, " ").toLowerCase();
  if (!text.trim()) return "unknown";
  const hits = SECTOR_WORDS.map(([sector, words]) => ({ sector, count: text.match(words)?.length || 0 }));
  const best = hits.reduce((top, item) => item.count > top.count ? item : top);
  return best.count ? best.sector : "other";
}

export function countTitles(jobs: DatedJob[]) {
  const counts = new Map<string, number>();
  for (const key of new Set(jobs.map((job) => `${job.role}\n${job.titleKey}`))) {
    const role = key.split("\n")[0];
    counts.set(role, (counts.get(role) || 0) + 1);
  }
  return counts;
}
const total = (counts: Map<string, number>) => [...counts.values()].reduce((sum, value) => sum + value, 0);

export type BoardFacts = { open: Map<string, number>; recent: Map<string, number> };

/** What the board showed at one moment. Null when it had no open job then. */
export function boardFacts(jobs: DatedJob[], at: number): BoardFacts | null {
  const past = jobs.filter((job) => job.published <= at);
  const open = past.filter((job) => job.closed === null || job.closed > at);
  if (!open.length) return null;
  return { open: countTitles(open), recent: countTitles(past.filter((job) => at - job.published < 90 * DAY)) };
}

export const FEATURES = ["base", "open", "recent", "pace", "size", "family", "sector"] as const;
const logit = (value: number) => Math.log(value / (1 - value));

/** One row per role, in NEXT_ROLES order. */
export function featureRows(facts: BoardFacts, sector: RoleSector, params: Pick<NextRoleParams, "base" | "sectorLift">): number[][] {
  const pace = Math.log1p(total(facts.recent));
  const openTotal = total(facts.open);
  return NEXT_ROLES.map((role) => {
    const sameFamily = NEXT_ROLES.filter((other) => other !== role && FAMILY.get(other) === FAMILY.get(role))
      .reduce((sum, other) => sum + (facts.open.get(other) || 0), 0);
    return [
      logit(params.base[role]), Math.log1p(facts.open.get(role) || 0), Math.log1p(facts.recent.get(role) || 0),
      pace, Math.log1p(openTotal), sameFamily / (openTotal + 3), params.sectorLift[sector]?.[role] ?? 0,
    ];
  });
}

export type NextRoleParams = { version: string; intercept: number; weights: readonly number[]; base: Record<string, number>;
  /** Log of: share of a role in the sector / share of the role in all sectors. */
  sectorLift: Partial<Record<RoleSector, Record<string, number>>>;
};

export function roleProbabilities(facts: BoardFacts, sector: RoleSector, params: NextRoleParams) {
  return featureRows(facts, sector, params).map((row, index) => {
    const score = row.reduce((sum, value, at) => sum + value * params.weights[at], params.intercept);
    return { role: NEXT_ROLES[index], probability: 1 / (1 + Math.exp(-score)), typical: params.base[NEXT_ROLES[index]] };
  }).sort((a, b) => b.probability - a.probability || a.role.localeCompare(b.role));
}

/** The test supports steps of 5% up to about 50%, and not more detail than that. */
export function percentLabel(probability: number) {
  if (probability < 0.05) return "under 5%";
  const rounded = Math.round(probability * 20) * 5;
  return rounded >= 50 ? "50% or more" : `about ${rounded}%`;
}

export function typicalLabel(ratio: number) {
  if (ratio >= 1.75) return `${Math.round(ratio)} times the typical startup`;
  if (ratio >= 1.25) return "a little above the typical startup";
  if (ratio > 0.8) return "the same as the typical startup";
  return "below the typical startup";
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

function reason(role: string, facts: BoardFacts) {
  const recent = facts.recent.get(role) || 0;
  const open = facts.open.get(role) || 0;
  const pace = total(facts.recent);
  if (recent) return `It posted ${plural(recent, "job title")} for this role in the last 90 days.`;
  if (open) return `It has ${plural(open, "older job title")} open for this role.`;
  return `It has no job for this role now. The estimate comes from how often startups post this role, and from the ${plural(pace, "job title")} that this company posted in 90 days.`;
}

export type NextRole = {
  role: string; percent: string; probability: number;
  times_typical: number; compared_with_typical: string; listed_now: boolean; reason: string;
};
export type NextRolesForecast = {
  method: string; status: "forecast" | "not_available";
  period: { from: string; to: string } | null;
  roles: NextRole[];
  /** The most probable role with no open job on the board: weaker evidence. */
  early_signal: (NextRole & { evidence: "weak" }) | null;
  note: string;
};

export const NEXT_ROLES_NOTE = "Chance that the company posts a new job for the role in the 30 days of the period. This is about job posts, not hires.";

function forecastFor(jobs: NextRoleJob[], storedSector: string, now: Date, params: NextRoleParams) {
  const facts = boardFacts(datedJobs(jobs), now.getTime());
  return facts && { facts, all: roleProbabilities(facts, roleSector(storedSector, jobs), params) };
}

export function forecastNextRoles(jobs: NextRoleJob[], storedSector: string, now: Date, params: NextRoleParams = NEXT_ROLE_PARAMS): NextRolesForecast {
  const result = forecastFor(jobs, storedSector, now, params);
  if (!result) {
    return {
      method: params.version, status: "not_available", period: null, roles: [], early_signal: null,
      note: "No forecast: the test covers only companies with an open job on an Ashby job board.",
    };
  }
  const describe = (item: (typeof result.all)[number]): NextRole => ({
    role: item.role, percent: percentLabel(item.probability), probability: Math.round(item.probability * 1000) / 1000,
    times_typical: Math.round((item.probability / item.typical) * 10) / 10,
    compared_with_typical: typicalLabel(item.probability / item.typical),
    listed_now: Boolean(result.facts.open.get(item.role)), reason: reason(item.role, result.facts),
  });
  const unlisted = result.all.find((item) => !result.facts.open.get(item.role));
  return {
    method: params.version, status: "forecast",
    period: { from: now.toISOString().slice(0, 10), to: new Date(now.getTime() + HORIZON_DAYS * DAY).toISOString().slice(0, 10) },
    roles: result.all.slice(0, 3).map(describe),
    early_signal: unlisted ? { ...describe(unlisted), evidence: "weak" } : null,
    note: NEXT_ROLES_NOTE,
  };
}

// ------------------------------------------------------- frozen forecasts

export type FrozenForecast = {
  companyDomain: string; frozenAt: string; modelVersion: string;
  /** Every role: [role, probability, typical probability, listed at the time]. */
  roles: Array<[string, number, number, 0 | 1]>;
};

/** A forecast that is stored before the outcome is known, so that nobody can change it later. */
export function freezeForecast(companyDomain: string, jobs: NextRoleJob[], storedSector: string, now: Date, params: NextRoleParams = NEXT_ROLE_PARAMS): FrozenForecast | null {
  const result = forecastFor(jobs, storedSector, now, params);
  if (!result) return null;
  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return {
    companyDomain, frozenAt: now.toISOString(), modelVersion: params.version,
    roles: result.all.map((item) => [item.role, round(item.probability), round(item.typical), result.facts.open.get(item.role) ? 1 : 0]),
  };
}

export type ForecastScore = {
  companies: number; posted: number; firstCorrect: number; top3Correct: number; commonTop3Correct: number;
  earlySignalCorrect: number; commonEarlyCorrect: number; earlySignalCases: number; brierSkill: number | null;
  bands: Array<{ from: number; to: number; forecasts: number; said: number; happened: number }>;
};

/** Scores forecasts whose 30 days are over. Forecasts that are still running are left out. */
export function scoreForecasts(frozen: FrozenForecast[], jobsByCompany: Map<string, NextRoleJob[]>, now: Date): ForecastScore {
  const edges = [0, 0.05, 0.1, 0.2, 0.3, 0.5, 1.01];
  const bands = edges.slice(1).map((to, index) => ({ from: edges[index], to, forecasts: 0, said: 0, happened: 0 }));
  const score: ForecastScore = { companies: 0, posted: 0, firstCorrect: 0, top3Correct: 0, commonTop3Correct: 0, earlySignalCorrect: 0, commonEarlyCorrect: 0, earlySignalCases: 0, brierSkill: null, bands };
  let error = 0;
  let baseError = 0;
  for (const item of frozen) {
    const start = Date.parse(item.frozenAt);
    const end = start + HORIZON_DAYS * DAY;
    const jobs = jobsByCompany.get(item.companyDomain);
    if (now.getTime() < end || !jobs) continue;
    const happened = new Set(datedJobs(jobs).filter((job) => job.published > start && job.published <= end).map((job) => job.role));
    score.companies += 1;
    for (const [role, probability, typical] of item.roles) {
      const outcome = happened.has(role) ? 1 : 0;
      error += (probability - outcome) ** 2;
      baseError += (typical - outcome) ** 2;
      const band = bands.find((entry) => probability >= entry.from && probability < entry.to)!;
      band.forecasts += 1; band.said += probability; band.happened += outcome;
    }
    if (!happened.size) continue;
    score.posted += 1;
    const common = [...item.roles].sort((a, b) => b[2] - a[2]);
    if (happened.has(item.roles[0][0])) score.firstCorrect += 1;
    if (item.roles.slice(0, 3).some(([role]) => happened.has(role))) score.top3Correct += 1;
    if (common.slice(0, 3).some(([role]) => happened.has(role))) score.commonTop3Correct += 1;
    // The early signal counts only when the company posted a role that it did not list before.
    if (!item.roles.some(([role, , , listed]) => !listed && happened.has(role))) continue;
    score.earlySignalCases += 1;
    if (happened.has(item.roles.find(([, , , listed]) => !listed)![0])) score.earlySignalCorrect += 1;
    if (happened.has(common.find(([, , , listed]) => !listed)![0])) score.commonEarlyCorrect += 1;
  }
  for (const band of bands) if (band.forecasts) { band.said /= band.forecasts; band.happened /= band.forecasts; }
  if (baseError) score.brierSkill = 1 - error / baseError;
  return score;
}
