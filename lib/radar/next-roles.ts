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
  ["Operations", "admin", /chief of staff/i],
  ["Operations", "admin", /executive assistant|\boffice\b|administrative|receptionist|\bEA\b/i],
  ["People and recruiting", "admin", /recruit|talent|\bpeople\b|\bhr\b|human resources/i],
  ["Customer and solutions", "gtm", /forward.?deployed|(solutions?|sales|field|deployment|implementation|customer|support|partner) (engineer|architect|consultant|strategist)|solution architect|pre.?sales/i],
  ["Sales", "gtm", /\b(sdr|bdr|xdr)s?\b|sales development|business development rep|account development|sales representative/i],
  ["Customer and solutions", "gtm", /implementation (manager|specialist|lead)/i],
  ["Sales", "gtm", /(head|vp|vice president|director|chief)\b.*\b(sales|revenue|gtm|go.to.market)|\bcro\b/i],
  ["Sales", "gtm", /account executive|\bae\b|account manage|sales manager|\bsales\b|founding gtm|\bgtm\b(?!.*(engineer|market|recruit))|account director/i],
  ["Sales", "gtm", /partner|business development|alliances/i],
  ["Customer and solutions", "gtm", /customer success|customer experience|\bcx\b|onboarding|implementation|support|renewals|customer (value|operations|education)|\bcsm\b/i],
  ["Marketing", "gtm", /market(ing|er)\b|growth|content|\bbrand\b|communit|communications|\bpr\b|social media|copywriter|demand gen|events?\b|paid media|\bseo\b|video/i],
  ["Finance and legal", "admin", /financ|accountant|accounting|controller|\bcfo\b|fp&a|\btax\b|payroll|treasury|billing|accounts (payable|receivable)/i],
  ["Finance and legal", "admin", /legal|counsel|attorney|paralegal|compliance|\brisk\b|\baml\b|regulatory/i],
  ["Product and design", "product", /design(er| lead| manager|)\b(?!.*engineer)|\bux\b/i],
  ["Product and design", "product", /product (manager|owner|lead|operations|management)|head of product|\bpm\b|director.*product/i],
  ["Software engineering", "engineering", /(engineering|software|eng) (manager|lead|director)|(head|vp|director),? (of )?engineering|\bcto\b|manager,? .*engineering/i],
  ["Hardware and manufacturing", "engineering", /hardware|electrical|mechanical|firmware|embedded|robotic|manufactur|avionics|technician|machinist|aerospace|assembl|welder|propulsion|\brf\b/i],
  ["AI, research and data", "engineering", /machine learning|\bml\b|research|\bai\b.*(engineer|scientist)|applied (ai|scien)|scientist/i],
  ["AI, research and data", "engineering", /\bdata\b|analytics|analyst/i],
  ["Software engineering", "engineering", /security/i],
  ["Software engineering", "engineering", /engineer|developer|programmer|member of technical staff|\bswe\b|\bsre\b|devops|infrastructure|full.?stack|back.?end|front.?end/i],
  ["Operations", "admin", /operations|\bops\b|program manager|project|strategy|generalist|logistics|supply chain|procurement|coordinator|specialist|associate/i],
];
/** Types of role, not exact titles: nobody can know if a company will hire an "Ops associate" or a "Head of ops". */
export const NEXT_ROLES = [...new Set(ROLE_RULES.map(([role]) => role))];
const FAMILY = new Map(ROLE_RULES.map(([role, family]) => [role, family]));

/** Titles that a job seeker can look for under each type. */
export const ROLE_EXAMPLES: Record<string, string> = {
  "Operations": "operations associate, head of operations or chief of staff",
  "People and recruiting": "recruiter, talent partner or head of people",
  "Customer and solutions": "customer success manager, solutions engineer or support",
  "Sales": "SDR, account executive, partnerships or head of sales",
  "Marketing": "growth, content or product marketing",
  "Finance and legal": "accountant, finance lead or counsel",
  "Product and design": "product manager or product designer",
  "Software engineering": "software engineer, security engineer or engineering manager",
  "Hardware and manufacturing": "mechanical engineer, electrical engineer or technician",
  "AI, research and data": "machine learning engineer, researcher or data analyst",
};

/** Pages that collect resumes and do not describe one job. */
const NOT_A_JOB = /talent (community|pool|network|pipeline)|(general|open|speculative|spontaneous) application|future (opportunit|opening|role)|don'?t see (a|your|the)|looking for another|join our (team|talent)|expression of interest/i;

export function nextRoleOf(wholeTitle: string): string | null {
  const title = wholeTitle.slice(0, 500);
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
    const titleKey = job.title.slice(0, 500).toLowerCase().replace(/\s*[-–(,|].*$/, "").trim();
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
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<[^<>]*>/g, " ").toLowerCase();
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
  if (recent) return `It posted ${plural(recent, "job title")} of this type in the last 90 days.`;
  if (open) return `It has ${plural(open, "older job title")} of this type open.`;
  return `It has no job of this type now. The estimate comes from how often startups post this type, and from the ${plural(pace, "job title")} that this company posted in 90 days.`;
}

const SECTOR_NAMES: Partial<Record<RoleSector, string>> = { ai_dev: "AI and software-tool", fintech: "Fintech", health_bio: "Health and biotech" };

/** The trend in the industry, when it is clearly above the average: 25% or more. */
function trend(role: string, sector: RoleSector, params: NextRoleParams) {
  const name = SECTOR_NAMES[sector];
  const lift = Math.exp(params.sectorLift[sector]?.[role] ?? 0);
  return name && lift >= 1.25 ? ` ${name} startups post this type more often than other startups.` : "";
}

/** Above this number of job titles, a company is too large for a "first hire". */
const SMALL_BOARD_TITLES = 10;

/** A type that we never saw on a small company's board, open or closed. It is a hint: the company can have such people already. */
function firstHire(role: string, jobs: DatedJob[]) {
  if (new Set(jobs.map((job) => job.titleKey)).size > SMALL_BOARD_TITLES || jobs.some((job) => job.role === role)) return "";
  return " We have not seen a job of this type at this company before, so it can be the first hire of this type.";
}

export type NextRole = {
  /** A type of role. "examples" gives titles that it covers. */
  role: string; examples?: string; percent: string; probability: number;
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

export const NEXT_ROLES_NOTE = "Chance that the company posts a new job of this type in the 30 days of the period. This is about job posts, not hires.";

function forecastFor(jobs: NextRoleJob[], storedSector: string, now: Date, params: NextRoleParams) {
  const facts = boardFacts(datedJobs(jobs), now.getTime());
  if (!facts) return null;
  const sector = roleSector(storedSector, jobs);
  return { facts, sector, all: roleProbabilities(facts, sector, params) };
}

export function forecastNextRoles(jobs: NextRoleJob[], storedSector: string, now: Date, params: NextRoleParams = NEXT_ROLE_PARAMS): NextRolesForecast {
  const result = forecastFor(jobs, storedSector, now, params);
  if (!result) {
    return {
      method: params.version, status: "not_available", period: null, roles: [], early_signal: null,
      note: "No forecast: the test covers only companies with an open job on an Ashby job board.",
    };
  }
  const dated = datedJobs(jobs).filter((job) => job.published <= now.getTime());
  const describe = (item: (typeof result.all)[number]): NextRole => ({
    role: item.role, examples: ROLE_EXAMPLES[item.role], percent: percentLabel(item.probability), probability: Math.round(item.probability * 1000) / 1000,
    times_typical: Math.round((item.probability / item.typical) * 10) / 10,
    compared_with_typical: typicalLabel(item.probability / item.typical),
    listed_now: Boolean(result.facts.open.get(item.role)), reason: reason(item.role, result.facts) + trend(item.role, result.sector, params) + firstHire(item.role, dated),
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
  /** Every role: [role, probability, typical probability, listed at the time, why]. Rows from before the rules have no "why". */
  roles: Array<[string, number, number, 0 | 1, ForecastRule?]>;
};

/** The fact behind a role's forecast. A score per rule shows which reasoning was wrong. */
export const FORECAST_RULES = {
  recent_2: "2 or more new job titles for this role in 90 days",
  recent_1: "1 new job title for this role in 90 days",
  old_open: "only an older job open for this role",
  none: "no job for this role",
} as const;
export type ForecastRule = keyof typeof FORECAST_RULES;

function ruleFor(role: string, facts: BoardFacts): ForecastRule {
  const recent = facts.recent.get(role) || 0;
  return recent >= 2 ? "recent_2" : recent ? "recent_1" : facts.open.get(role) ? "old_open" : "none";
}

/** A forecast that is stored before the outcome is known, so that nobody can change it later. */
export function freezeForecast(companyDomain: string, jobs: NextRoleJob[], storedSector: string, now: Date, params: NextRoleParams = NEXT_ROLE_PARAMS): FrozenForecast | null {
  const result = forecastFor(jobs, storedSector, now, params);
  if (!result) return null;
  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return {
    companyDomain, frozenAt: now.toISOString(), modelVersion: params.version,
    roles: result.all.map((item) => [item.role, round(item.probability), round(item.typical), result.facts.open.get(item.role) ? 1 : 0, ruleFor(item.role, result.facts)]),
  };
}

const EARLY_ROLES = 3;

/** Early checks after 7 and 14 days show the direction. Only the check after 30 days tests the percentages. */
export const CHECK_DAYS = [7, 14, HORIZON_DAYS] as const;

export type ForecastScore = {
  days: number; companies: number;
  /** The period is over, but we did not read the job board after it. These are not counted as misses. */
  notRead: number;
  posted: number; firstCorrect: number; top3Correct: number; commonTop3Correct: number;
  /** Of the 3 named roles, how many the company posted. */
  namedCorrect: number; commonNamedCorrect: number;
  /** All roles that the companies posted. namedCorrect / postedRoles is the share that we found: a missed role costs more than a wrong guess. */
  postedRoles: number;
  /** The same for types that the company did not have open: the first 3 of them, ours and the most common ones. */
  postedEarlyRoles: number; namedEarlyCorrect: number; commonEarlyNamedCorrect: number;
  earlySignalCorrect: number; commonEarlyCorrect: number; earlySignalCases: number; brierSkill: number | null;
  bands: Array<{ from: number; to: number; forecasts: number; said: number; happened: number }>;
  rules: Array<{ rule: ForecastRule; forecasts: number; said: number; happened: number }>;
  /** Where the 3 named roles went wrong: named but not posted, and posted but not named. */
  roles: Array<{ role: string; namedRight: number; namedWrong: number; missed: number }>;
};

type ScoreOptions = {
  days?: number;
  /** Last time that we read each company's job board. Leave it out when it is not known for any company. */
  boardReadAt?: Map<string, string>;
};

/** Scores forecasts whose period is over. Forecasts that are still running are left out. */
export function scoreForecasts(frozen: FrozenForecast[], jobsByCompany: Map<string, NextRoleJob[]>, now: Date, { days = HORIZON_DAYS, boardReadAt }: ScoreOptions = {}): ForecastScore {
  const edges = [0, 0.05, 0.1, 0.2, 0.3, 0.5, 1.01];
  const bands = edges.slice(1).map((to, index) => ({ from: edges[index], to, forecasts: 0, said: 0, happened: 0 }));
  const rules = (Object.keys(FORECAST_RULES) as ForecastRule[]).map((rule) => ({ rule, forecasts: 0, said: 0, happened: 0 }));
  const roles = new Map(NEXT_ROLES.map((role) => [role, { role, namedRight: 0, namedWrong: 0, missed: 0 }]));
  const score: ForecastScore = {
    days, companies: 0, notRead: 0, posted: 0, firstCorrect: 0, top3Correct: 0, commonTop3Correct: 0, namedCorrect: 0, commonNamedCorrect: 0,
    postedRoles: 0, postedEarlyRoles: 0, namedEarlyCorrect: 0, commonEarlyNamedCorrect: 0,
    earlySignalCorrect: 0, commonEarlyCorrect: 0, earlySignalCases: 0, brierSkill: null, bands: [], rules: [], roles: [],
  };
  const full = days === HORIZON_DAYS;
  let error = 0;
  let baseError = 0;
  for (const item of frozen) {
    const start = Date.parse(item.frozenAt);
    const end = start + days * DAY;
    if (now.getTime() < end) continue;
    const jobs = jobsByCompany.get(item.companyDomain);
    if (!jobs || (boardReadAt && !(Date.parse(boardReadAt.get(item.companyDomain) || "") >= end))) { score.notRead += 1; continue; }
    const happened = new Set(datedJobs(jobs).filter((job) => job.published > start && job.published <= end).map((job) => job.role));
    score.companies += 1;
    if (full) {
      for (const [role, probability, typical, , rule] of item.roles) {
        const outcome = happened.has(role) ? 1 : 0;
        error += (probability - outcome) ** 2;
        baseError += (typical - outcome) ** 2;
        for (const group of [bands.find((entry) => probability >= entry.from && probability < entry.to), rules.find((entry) => entry.rule === rule)]) {
          if (group) { group.forecasts += 1; group.said += probability; group.happened += outcome; }
        }
      }
    }
    if (!happened.size) continue;
    score.posted += 1;
    const named = item.roles.slice(0, 3).map(([role]) => role);
    const common = [...item.roles].sort((a, b) => b[2] - a[2]);
    const commonNamed = common.slice(0, 3).map(([role]) => role);
    const right = named.filter((role) => happened.has(role)).length;
    const commonRight = commonNamed.filter((role) => happened.has(role)).length;
    if (happened.has(named[0])) score.firstCorrect += 1;
    if (right) score.top3Correct += 1;
    if (commonRight) score.commonTop3Correct += 1;
    score.namedCorrect += right;
    score.commonNamedCorrect += commonRight;
    score.postedRoles += happened.size;
    const early = (roles: FrozenForecast["roles"]) => roles.filter(([, , , listed]) => !listed);
    const count = (roles: FrozenForecast["roles"]) => roles.filter(([role]) => happened.has(role)).length;
    score.postedEarlyRoles += count(early(item.roles));
    score.namedEarlyCorrect += count(early(item.roles).slice(0, EARLY_ROLES));
    score.commonEarlyNamedCorrect += count(early(common).slice(0, EARLY_ROLES));
    for (const entry of roles.values()) {
      if (named.includes(entry.role)) entry[happened.has(entry.role) ? "namedRight" : "namedWrong"] += 1;
      else if (happened.has(entry.role)) entry.missed += 1;
    }
    // The early signal counts only when the company posted a role that it did not list before.
    if (!item.roles.some(([role, , , listed]) => !listed && happened.has(role))) continue;
    score.earlySignalCases += 1;
    if (happened.has(item.roles.find(([, , , listed]) => !listed)![0])) score.earlySignalCorrect += 1;
    if (happened.has(common.find(([, , , listed]) => !listed)![0])) score.commonEarlyCorrect += 1;
  }
  for (const group of [...bands, ...rules]) if (group.forecasts) { group.said /= group.forecasts; group.happened /= group.forecasts; }
  if (full) { score.bands = bands; score.rules = rules.filter((rule) => rule.forecasts); }
  score.roles = [...roles.values()].filter((role) => role.namedRight + role.namedWrong + role.missed);
  if (baseError) score.brierSkill = 1 - error / baseError;
  return score;
}

export type ModelScore = { modelVersion: string; score: ForecastScore };

/** One score for each method and each check. Methods never share a score. */
export function scoreByModel(frozen: FrozenForecast[], jobsByCompany: Map<string, NextRoleJob[]>, now: Date, boardReadAt?: Map<string, string>): ModelScore[] {
  return [...new Set(frozen.map((item) => item.modelVersion))].flatMap((modelVersion) => {
    const own = frozen.filter((item) => item.modelVersion === modelVersion);
    return CHECK_DAYS.map((days) => ({ modelVersion, score: scoreForecasts(own, jobsByCompany, now, { days, boardReadAt }) }))
      .filter(({ score }) => score.companies + score.notRead > 0);
  });
}

/** Scored companies that posted a job, before a new version can replace the present one. */
export const MIN_CASES_TO_CHANGE = 200;

/**
 * A new version replaces the present one only when it had less error on
 * forecasts that neither version learned from, and luck does not explain it.
 * It must also find at least as many of the posted types in its first 3, because
 * a missed role costs a job seeker more than a wrong guess.
 * Input: for each company, error of the present version minus error of the new
 * one, and posted types found by the new version minus those found by the present one.
 */
export function newVersionWins(gains: number[], extraFound = 0): { wins: boolean; gain: number; low: number; high: number } {
  const mean = gains.reduce((sum, value) => sum + value, 0) / (gains.length || 1);
  const variance = gains.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, gains.length - 1);
  const margin = 1.96 * Math.sqrt(variance / (gains.length || 1));
  return { wins: gains.length >= MIN_CASES_TO_CHANGE && mean - margin > 0 && extraFound >= 0, gain: mean, low: mean - margin, high: mean + margin };
}
