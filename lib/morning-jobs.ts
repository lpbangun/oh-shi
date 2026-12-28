/**
 * The morning check: which jobs are new on the boards of our board list since
 * the last check, and which of them have a startup role in the title. Plain
 * rules, no AI. scripts/sources/board-list.ts reads the boards;
 * import-board-index.ts then decides if the company is a startup.
 */
import type { NormalizedJob } from "./ats-adapters";

export type RoleGroup = "engineering" | "data_ai" | "product" | "design" | "sales" | "marketing" | "customer" | "operations" | "talent";

/** The first group that matches wins, so the narrow names come first. */
const ROLES: Array<[RoleGroup, RegExp]> = [
  ["operations", /\b(?:chief of staff|founder'?s'? (?:associate|office)|founders? associate|founding (?:operations|operator|generalist)|(?:business|strategic|revenue|sales|gtm|growth|product|startup) operations|biz ?ops|rev ?ops|strategy (?:and|&) operations|operations generalist|generalist)\b/],
  ["sales", /\b(?:sdrs?|bdrs?|(?:sales|business|account|market) development (?:rep|representative|associate|manager|lead|specialist|intern)s?|sales development|account executives?|founding (?:sales|account executive|ae|gtm)|solutions? (?:engineer|consultant|architect|architecture)s?|sales engineers?|gtm|go[- ]to[- ]market|partnerships? (?:manager|lead|associate)s?|head of sales|inside sales)\b/],
  ["data_ai", /\b(?:(?:machine learning|ml|ai|deep learning|applied|research|data|analytics|nlp|computer vision|llm)[ /&-]+(?:\w+[ /&-]+)?(?:engineer|scientist|researcher|analyst|developer|architect)s?|data (?:engineering|science|analytics)|member of technical staff|mts)\b/],
  ["engineering", /\b(?:software|swe|sde|back[- ]?end|front[- ]?end|full[- ]?stack|mobile|ios|android|web|platform|infrastructure|cloud|devops|site reliability|sre|security|product|founding|applied ai|ai|ml|forward[- ]deployed|embedded|firmware|robotics|systems|application|api|python|java|javascript|typescript|react|golang|rust|kernel|network|qa|test automation)[ /,-]+(?:\w+[ /,-]+){0,2}(?:engineer|developer|programmer)s?\b|\b(?:software|web|app) (?:engineering|development)\b|\b(?:sre|devops|swe)\b|\bengineering manager\b|\bfounding engineer\b/],
  ["product", /\b(?:(?:technical |associate |senior |group |principal |founding )?product (?:manager|management|owner|lead|operations)s?|head of product|technical program managers?)\b/],
  ["design", /\b(?:(?:product|ux|ui|ux\/ui|ui\/ux|brand|visual|web|interaction|founding) designers?|ux researchers?)\b/],
  ["marketing", /\b(?:(?:product|growth|content|digital|performance|field|demand|lifecycle|brand|developer|founding|events?|community) (?:marketing|marketer)|growth (?:manager|lead)|demand generation|head of (?:marketing|growth)|marketing (?:manager|associate|coordinator|specialist|lead|intern|director)|developer (?:relations|advocate)|growth (?:engineer|associate|analyst|hacker)|social media)\b/],
  ["customer", /\b(?:customer (?:success|experience|support|engineer)|client success|implementation (?:manager|specialist|consultant|engineer)|technical support|support engineer|onboarding (?:manager|specialist)|technical account manager)\b/],
  ["talent", /\b(?:recruiters?|technical sourcer|sourcers?|talent (?:acquisition|partner|lead|manager|coordinator|associate)|recruiting (?:coordinator|manager|lead)|people operations|head of people)\b/],
];

/** Jobs in care, shops, trades and driving that share a word with a startup role. */
const NOT_STARTUP_ROLE = /\b(?:nurse|nursing|rn|lpn|physician|therapist|clinician|veterinar\w*|dental|medical assistant|caregiver|teacher|tutor|driver|cashier|barista|cook|chef|server|bartender|janitor\w*|custodian|warehouse|forklift|electrician|plumber|hvac|welder|mechanic|roof\w*|landscap\w*|store manager|retail|security (?:officer|guard)|loan officer|insurance agent|real estate agent|1099|commission only)\b/;
const EARLY_CAREER = /\b(?:junior|jr|entry[- ]level|new grad(?:uate)?|graduate|intern(?:ship)?|co-?op|apprentice|associate|early[- ]career|university|campus|[a-z]+ i)\b/;

const plain = (title: string) => title.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

/** The startup role that a title names, or null. */
export function startupRole(title: string): RoleGroup | null {
  const words = plain(title);
  if (NOT_STARTUP_ROLE.test(words)) return null;
  return ROLES.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

export function isEarlyCareer(title: string) {
  return EARLY_CAREER.test(plain(title));
}

/** A short print of a job number: 36 bits, so two jobs of one board do not meet in practice. */
export function jobPrint(externalId: string) {
  let a = 2166136261;
  let b = 5381;
  for (let index = 0; index < externalId.length; index += 1) {
    a = Math.imul(a ^ externalId.charCodeAt(index), 16777619) >>> 0;
    b = (Math.imul(b, 33) + externalId.charCodeAt(index)) >>> 0;
  }
  const digits = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_";
  let out = "";
  for (let index = 0; index < 5; index += 1) { out += digits[a & 63]; a >>>= 6; }
  return out + digits[b & 63];
}

/** Job prints of each board at its last check: "ashby:acme<tab>print print ..." without the spaces. */
export function readSeenJobs(text: string) {
  const seen = new Map<string, Set<string>>();
  for (const line of text.split("\n")) {
    const [key, prints] = line.split("\t");
    if (key && prints !== undefined) seen.set(key, new Set(prints.match(/.{6}/g) || []));
  }
  return seen;
}

export function writeSeenJobs(seen: Map<string, Set<string>>) {
  return [...seen].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, prints]) => `${key}\t${[...prints].join("")}`).join("\n") + "\n";
}

const HOUR = 3_600_000;
/** A job that we did not see before but that is older than this was opened again or moved, so it is not new. */
export const NEW_JOB_MAX_AGE_DAYS = 7;
/** For a board without an earlier check, only the date can tell. */
export const FIRST_CHECK_HOURS = 26;

/**
 * The jobs that are new since the last check of this board. before: the prints
 * of that check, or undefined when there was none. A job with no date is new
 * only when an earlier check did not have it.
 */
export function newJobs(jobs: NormalizedJob[], before: Set<string> | undefined, now: Date) {
  return jobs.filter((job) => {
    const time = Date.parse(job.publishedAt || "");
    const age = Number.isFinite(time) ? now.getTime() - time : null;
    if (!before) return age !== null && age <= FIRST_CHECK_HOURS * HOUR;
    return !before.has(jobPrint(job.externalId)) && (age === null || age <= NEW_JOB_MAX_AGE_DAYS * 24 * HOUR);
  });
}

export type NewJobRow = { found: string; provider: string; board: string; company: string; title: string; role: RoleGroup; early: boolean; location: string; posted: string; onSite: boolean; url: string };

/**
 * Boards to give to the import first: they have a new startup role and the site
 * does not follow them yet. Ashby and Gem come first, because most of their
 * boards are startups; then the boards with the most new startup roles.
 */
export function morningBoards(rows: NewJobRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) if (!row.onSite) counts.set(`${row.provider}:${row.board}`, (counts.get(`${row.provider}:${row.board}`) || 0) + 1);
  const mostlyStartups = (key: string) => (/^(?:ashby|gem):/.test(key) ? 1 : 0);
  return [...counts].sort(([a, x], [b, y]) => mostlyStartups(b) - mostlyStartups(a) || y - x || (a < b ? -1 : 1)).map(([key]) => key);
}
