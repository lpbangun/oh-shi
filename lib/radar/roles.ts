/**
 * Fine-grained roles (finer than the board's 7 role families) for predicting
 * which roles a company will open next. Rules first; the LLM only names the
 * titles no rule matches, cached per title.
 */
import { completeJson, type LlmDeps } from "./llm";

export const ROLES = [
  "Founding engineer", "Software engineer", "Frontend engineer", "Backend engineer",
  "Full-stack engineer", "Mobile engineer", "ML / AI engineer", "Research scientist",
  "Data scientist / analyst", "Data engineer", "Infrastructure / DevOps", "Security engineer",
  "Hardware engineer", "Engineering manager", "Product manager", "Product designer",
  "Account executive", "SDR / BDR", "Sales leadership", "Solutions / sales engineer",
  "Customer success", "Support", "Marketing", "Recruiting / people", "Operations",
  "Finance", "Legal", "Other",
] as const;

export type Role = (typeof ROLES)[number];

const RULES: Array<[RegExp, Role]> = [
  [/\bfounding\b.*\b(engineer|developer)\b|\bfirst engineer\b/i, "Founding engineer"],
  [/\b(engineering|eng)\s+manager\b|\bhead of engineering\b|\bvp,? engineering\b|\bcto\b/i, "Engineering manager"],
  [/\b(machine learning|ml|ai|llm|applied ai)\b.*\b(engineer|developer)\b|\bml engineer\b/i, "ML / AI engineer"],
  [/\bresearch (scientist|engineer)\b|\bresearcher\b/i, "Research scientist"],
  [/\bdata engineer\b|\banalytics engineer\b/i, "Data engineer"],
  [/\bdata (scientist|analyst)\b|\banalyst\b/i, "Data scientist / analyst"],
  [/\b(devops|sre|site reliability|infrastructure|platform|cloud)\b.*\b(engineer|developer)?\b/i, "Infrastructure / DevOps"],
  [/\bsecurity\b/i, "Security engineer"],
  [/\b(hardware|electrical|mechanical|firmware|embedded|robotics)\b/i, "Hardware engineer"],
  [/\b(ios|android|mobile|react native)\b/i, "Mobile engineer"],
  [/\bfront[-\s]?end\b/i, "Frontend engineer"],
  [/\bback[-\s]?end\b/i, "Backend engineer"],
  [/\bfull[-\s]?stack\b/i, "Full-stack engineer"],
  [/\b(software|swe|developer|programmer)\b|\bengineer\b/i, "Software engineer"],
  [/\bproduct manager\b|\bhead of product\b|\bproduct lead\b|\bpm\b/i, "Product manager"],
  [/\b(designer|design lead|ux|ui)\b/i, "Product designer"],
  [/\b(solutions|sales|forward[-\s]deployed|field)\s+engineer\b|\bsolutions architect\b/i, "Solutions / sales engineer"],
  [/\b(sdr|bdr|sales development|business development rep)\b/i, "SDR / BDR"],
  [/\b(head of sales|vp,? sales|sales director|sales lead|cro)\b/i, "Sales leadership"],
  [/\baccount executive\b|\b\bae\b|\baccount manager\b/i, "Account executive"],
  [/\bcustomer success\b|\bonboarding\b|\bimplementation\b/i, "Customer success"],
  [/\bsupport\b/i, "Support"],
  [/\b(marketing|growth|content|brand|community|communications|pr)\b/i, "Marketing"],
  [/\b(recruit|talent|people|hr|human resources)\b/i, "Recruiting / people"],
  [/\b(finance|accountant|accounting|controller|cfo|fp&a)\b/i, "Finance"],
  [/\b(legal|counsel|attorney|paralegal|compliance)\b/i, "Legal"],
  [/\b(operations|ops|chief of staff|program manager|project manager|office)\b/i, "Operations"],
];

export function roleFromTitle(title: string): Role | null {
  for (const [pattern, role] of RULES) if (pattern.test(title)) return role;
  return null;
}

export function normalizeTitleKey(title: string) {
  return title.toLowerCase().replace(/\(.*?\)|\[.*?\]/g, " ").replace(/[^a-z0-9+#]+/g, " ").replace(/\b(senior|sr|junior|jr|staff|principal|lead|ii|iii|iv|i)\b/g, " ").replace(/\s+/g, " ").trim();
}

/** Classify titles: rules, then one LLM call per 50 unmatched unique titles. */
export async function classifyTitles(titles: string[], deps: LlmDeps) {
  const result = new Map<string, Role>();
  const unmatched = new Set<string>();
  for (const title of titles) {
    const role = roleFromTitle(title);
    if (role) result.set(title, role);
    else unmatched.add(title);
  }
  const pending = [...unmatched];
  for (let index = 0; index < pending.length; index += 50) {
    const batch = pending.slice(index, index + 50);
    const allowed = new Set<string>(ROLES);
    const reply = await completeJson({
      task: "role_titles_v1",
      system: `Map each job title to exactly one role from this list: ${ROLES.join("; ")}.`,
      user: JSON.stringify({ schema: '{"roles":{"<title>":"<role>"}}', titles: batch }),
      maxTokens: 1500,
      validate: (value) => {
        const roles = (value as { roles?: Record<string, unknown> })?.roles;
        return roles && typeof roles === "object" ? roles : null;
      },
    }, deps);
    for (const title of batch) {
      const role = String(reply.value?.[title] || "");
      result.set(title, (allowed.has(role) ? role : "Other") as Role);
    }
  }
  return result;
}
