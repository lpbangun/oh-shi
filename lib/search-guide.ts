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

const CLEAR_ROLE = 0.05;

/** A single word below this is close to nothing in the guide: "Notion", "asdf". */
const UNKNOWN_WORD = 0.575;

export type Guess = { kind: "unknown" } | { kind: "topic" } | { kind: "role"; first: string[]; second: string[] };

export function guessRoleOrTopic(text: string, wish: Float32Array): Guess {
  const nearest = closest(wish, roles, 3);
  const [first] = nearest;
  const [topic] = closest(wish, topics, 1);
  if (!/\s/.test(text.trim()) && Math.max(first.score, topic.score) < UNKNOWN_WORD) return { kind: "unknown" };
  if (first.score - topic.score <= ROLE_MARGIN) return { kind: "topic" };
  // One role is clearly the closest: the next one is then another job, not another name for it.
  const other = nearest.find(({ index }) => guide.roles[index].titles[0] !== guide.roles[first.index].titles[0])!;
  return { kind: "role", first: guide.roles[first.index].titles, second: first.score - other.score > CLEAR_ROLE ? [] : guide.roles[other.index].titles };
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
  software: "software engineer or software developer or developer or full stack or frontend or backend or software",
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
  finance: "finance or financial or accountant or accounting or controller or fp&a or treasury",
  accounting: "accountant or accounting or controller or bookkeeper",
  writing: "writer or copywriter or editor or editorial",
  legal: "legal or counsel or attorney or paralegal",
  internships: "intern or internship",
  research: "research or researcher or scientist",
};

/** "finance or accounting" becomes the titles of both fields. A list that also names a title, such as "data analyst or analytics", stays as it is. */
export function widenFields(q: string) {
  const fields = q.split(/\s+or\s+/i).map((part) => FIELD_TITLES[part.trim().toLowerCase()]);
  return fields.every(Boolean) ? fields.join(" or ") : q;
}

const TITLES = [...new Set([...guide.roles.flatMap(({ titles }) => titles), "customer success", "product design", "growth marketing", "designer"])]
  .filter((title) => /\s/.test(title) || /(?:er|or|ist|ant|ian|ey|nurse|paralegal|cook|chef)$/.test(title))
  .sort((a, b) => b.length - a.length);

/**
 * The job titles that a longer sentence names: "do growth marketing", "build apps as a software engineer".
 * In "make videos and posts for social media" the title is a small part, so the meaning of the sentence decides.
 */
export function titlesIn(sentence: string) {
  let rest = ` ${sentence.toLowerCase().replace(/[^\p{L}\p{N}&]+/gu, " ").trim()} `;
  const titles = TITLES.filter((title) => {
    const found = [` ${title} `, ` ${title}s `].find((words) => rest.includes(words));
    if (found) rest = rest.replace(found, "  ");
    return Boolean(found);
  });
  const words = (text: string) => text.split(" ").filter((word) => word.length > 1 && !/^(?:in|on|at|for|and|or|of|to|the|with|as)$/.test(word)).length;
  return words(titles.join(" ")) >= words(sentence.toLowerCase()) / 2 ? titles : [];
}

/** Two or more words, such as "growth marketing" or "software engineer", ask for exactly that and not for the whole work field. */
export const titlesForField = (words: string | null) => {
  const field = (words || "").trim();
  return FIELD_TITLES[field.toLowerCase()] || (/\s/.test(field) ? field : null);
};
