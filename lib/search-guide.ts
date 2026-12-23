import guide from "./search-guide.json";
import packed from "./search-guide-vectors.json";
import { closest, unpackVectors } from "./vectors";

/**
 * A small written guide that turns a sentence into something the search can use:
 * "I like talking to clients and fixing their issues" is close to the text of
 * "customer support", so the search looks for those job titles. After a change
 * of search-guide.json, run scripts/search-guide/build.py.
 */
const roles = unpackVectors(packed.roles);
const topics = unpackVectors(packed.topics);
const topicCompanies = unpackVectors(packed.topicCompanies);

/**
 * A sentence is about a role only when it is clearly closer to a role than to a
 * company field. A role that is read as a field still gives useful jobs; the
 * other mistake does not. Of 78 test sentences, 70 were read right.
 */
const ROLE_MARGIN = 0.03;

/** A single word below this is close to nothing in the guide: "Notion", "asdf". */
const UNKNOWN_WORD = 0.575;

export type Guess = { kind: "unknown" } | { kind: "topic" } | { kind: "role"; first: string[]; second: string[] };

export function guessRoleOrTopic(text: string, wish: Float32Array): Guess {
  const [first, second] = closest(wish, roles, 2);
  const [topic] = closest(wish, topics, 1);
  if (!/\s/.test(text.trim()) && Math.max(first.score, topic.score) < UNKNOWN_WORD) return { kind: "unknown" };
  if (first.score - topic.score <= ROLE_MARGIN) return { kind: "topic" };
  return { kind: "role", first: guide.roles[first.index].titles, second: guide.roles[second.index].titles };
}

/** "edtech" says little, so the closest written field is mixed in: "education, schools, teachers and learning apps". */
export function widenTopic(company: Float32Array) {
  const [{ index }] = closest(company, topicCompanies, 1);
  const known = topicCompanies.subarray(index * company.length, (index + 1) * company.length);
  const length = Math.hypot(...known) || 1;
  return company.map((value, at) => value + known[at] / length);
}

/**
 * Our work fields are wide: "GTM" holds sales and marketing, and "Product"
 * holds designers and product managers. These words ask for a smaller group.
 */
const FIELD_TITLES: Readonly<Record<string, string>> = {
  sales: "sales or account executive or sales development representative or account manager or business development",
  marketing: "marketing or marketer or brand or content or communications or seo or demand generation",
  growth: "growth",
  design: "designer or design or ux",
  designer: "designer or ux",
  product: "product manager or product lead or product owner or head of product or product operations or product director",
  recruiting: "recruiter or talent",
  talent: "talent or recruiter",
  hr: "hr or human resources or people operations or people partner",
  "human resources": "hr or human resources or people operations or people partner",
  data: "data or analytics or analyst",
  analytics: "analytics or analyst or data",
  operations: "operations or ops or strategy or chief of staff",
  ops: "operations or ops or strategy or chief of staff",
  research: "research or researcher or scientist",
};

export const titlesForField = (words: string | null) => FIELD_TITLES[(words || "").trim().toLowerCase()] || null;
