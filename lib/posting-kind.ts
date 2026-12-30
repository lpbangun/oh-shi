/**
 * What a posting is, from its title alone. No outside call.
 *
 * - "role": one real opening (the default).
 * - "open_application": the company invites people to pitch themselves with
 *   no role named ("General Application", "Create your own role", "Don't see
 *   a role for you?", "Join our Talent Community").
 * - "role_pool": a standing pool for one named role or team ("Software
 *   Engineer - Future Openings", "Sales Talent Community").
 * - "on_call": freelance, 1099, per diem and PRN work, named in the title.
 *   It is real work, but not a job at the company.
 *
 * None of the last three is one job, so they stay out of every count
 * that treats a posting as one role: long-open, longest open, reposts, new
 * jobs, open roles by type, forecasts and ghost-job facts.
 * A normal job whose title only contains a word such as "General" ("General
 * Counsel", "Talent Community Manager") stays a "role".
 */
export type PostingKind = "role" | "open_application" | "role_pool" | "on_call";

/** Raise when the rules change, so stored rows are classified again. */
export const POSTING_KIND_VERSION = 3;

const INVITE = new RegExp([
  String.raw`\bgeneral\s+(?:job\s+|internship\s+)?(?:consideration|applications?|applicants?|app|submissions?|interest(?:\s+application)?|expression\s+of\s+interest)\b`,
  String.raw`\bgeneral\s*/\s*opportunistic\s+application\b`,
  String.raw`\bopen\s+(?:applications?|resume\s+submission)\b`,
  String.raw`^\W*open\s+role\b`,
  String.raw`\b(?:create|propose|bring|pitch|design|make|define)\s+(?:us\s+on\s+a\s+|your\s+|a\s+)?(?:own\s+)?role\b`,
  String.raw`\bcreate\s+your\s+own\b`,
  String.raw`\bpitch\s+(?:us|your\s*self)\b`,
  String.raw`\bdon.?t\s+see\b`,
  String.raw`\b(?:not\s+seeing|can.?t\s+find|couldn.?t\s+find|didn.?t\s+find|no\s+role)\b.*\b(?:role|position|fit|job|opening|opportunity|you)\b`,
  String.raw`\bjob\s+not\s+listed\b`,
  String.raw`^\W*looking\s+for\s+(?:another|a\s+different|other)\b.*\b(?:role|position|job)\b`,
  String.raw`\blet.?s\s+connect\b`,
  String.raw`^\W*introduce\s+yourself\b`,
  String.raw`\(\s*evergreen\s*\)|\bevergreen\s+(?:role|req|requisition|posting)\b`,
  String.raw`\bexpression\s+of\s+interest\b`,
  String.raw`\btalent\s+(?:community|pool|network)\b(?!\s+(?:manager|lead|coordinator|specialist|partner|director|program|operations))`,
  String.raw`\bfuture\s+(?:\w+\s+)?(?:openings?|opportunit(?:y|ies)|roles?|positions?)\b`,
  String.raw`\bspontaneous\s+application\b`,
  String.raw`\bany\s+(?:role|position)\s+not\s+(?:currently\s+)?listed\b`,
].join("|"), "i");

/** "Per Diem is hiring a developer" is a company with that name, not on-call work. */
const ON_CALL = /\bfreelanc(?:e|er|ers|ing)\b(?!\s+(?:platform|marketplace|operations|network|community|manager|partnerships?))|\b1099\b(?!\s+(?:tax|filing|reporting|compliance|product))|\bper[- ]diem\b(?!\s+(?:is|has|was)\b)|\bPRN\b|\bcommission[- ]only\b/i;

/** A word that names a job or a team: what makes an invitation a pool for one role. */
const ROLE_WORD = /\b(?:\w+(?:ist|ian)s?|engineers?|developers?|designers?|scientists?|researchers?|analysts?|managers?|specialists?|associates?|representatives?|coordinators?|counsel|recruiters?|accountants?|nurses?|physicians?|technicians?|operators?|consultants?|sales|marketing|operations|engineering|design|product|finance|legal|support|success|data|security|clinical|retirement|franchise|insurance|partner|intern(?:ship)?s?)\b/i;

/** Words that only fill out the invitation itself. */
const FILLER = /\b(?:join|our|us|the|a|an|at|for|to|you|your|we|here|apply|directly|feel|free|submit|any|all|levels?|remote|hybrid|on-?site|role|roles|position|positions|opportunit(?:y|ies)|looking|right|perfect|fit|what|are|is|see|seeing|find|job|jobs|not|currently|listed|interested|interest|general|application|applications|community|pool|network|talent|future|openings?|contract|open|another|different|other|have|background|lets?|connect|evergreen|here|couldn|can|didn|don|t)\b/gi;

export function postingKind(title: string | null | undefined): PostingKind {
  const text = String(title || "").slice(0, 500).replace(/\s+/g, " ").trim();
  if (!text || !INVITE.test(text)) return ON_CALL.test(text) ? "on_call" : "role";
  const rest = text.replace(new RegExp(INVITE.source, "gi"), " ").replace(FILLER, " ");
  return ROLE_WORD.test(rest) ? "role_pool" : "open_application";
}

export const isSingleRole = (title: string | null | undefined) => postingKind(title) === "role";

/** SQL condition for "one real opening", for queries on the jobs table. */
export const singleRoleSql = (alias = "jobs") => `COALESCE(${alias}.posting_kind, 'role') = 'role'`;
