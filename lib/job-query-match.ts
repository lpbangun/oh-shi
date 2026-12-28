/**
 * Word matching for the job search `q`.
 *
 * Every word of the query must start a word in the job (title, company, role
 * family, location, sector), so "agent" finds "Agentic" but "pm" does not find
 * "development". A title that holds the words ranks above a job that only
 * matches through its other fields. "or" and commas separate alternatives.
 */
const FILLER = new Set((
  "a an and any are as at best can could cool find for from get give good great has have help hiring i in interesting is it " +
  "job jobs latest like look looking me most my need new of on opening openings opportunities opportunity or please position " +
  "positions recent relevant role roles search show some startup startups that the there these they this to top want what which " +
  "who with work company companies"
).split(" "));

/** Names for the same thing. The query may use any of them. */
const SYNONYMS: readonly (readonly string[])[] = [
  ["chief of staff"],
  ["member of technical staff", "mts"],
  ["sales development representative", "sales development rep", "sdr", "business development representative", "business development rep", "bdr"],
  ["software engineer", "swe"],
  ["product manager", "pm"],
  ["go to market", "gtm"],
  ["recruiter", "recruiting", "talent acquisition", "sourcer"],
  ["customer success manager", "csm"],
  ["artificial intelligence", "ai"],
  ["machine learning", "ml"],
  ["financial technology", "fintech"],
  ["education technology", "edtech"],
  ["legal technology", "legaltech"],
  ["healthcare", "healthtech"],
  ["climate", "cleantech", "climatetech"],
];

const PUNCTUATION = ["(", ")", "/", "-", "–", ",", "&", ":", ".", "|", "+", "'"];

export function normalizeWords(value: string) {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** SQL twin of normalizeWords, padded so a term can match on word starts. */
export function normalizedSql(expression: string) {
  return spacedSql(`LOWER(${expression})`);
}

/** The second half of normalizedSql, for text that is in lower case already. */
function spacedSql(lowered: string) {
  const replaced = PUNCTUATION.reduce(
    (sql, mark) => `REPLACE(${sql}, '${mark === "'" ? "''" : mark}', ' ')`,
    lowered
  );
  return `(' ' || REPLACE(REPLACE(${replaced}, '  ', ' '), '  ', ' ') || ' ')`;
}

/** Keeps the SQL text well below D1's 100 KB limit. */
const MAX_TERMS = 40;

/** Each inner list holds spellings of one idea; a job must match one of each. */
/** "GTM engineering" is also written "GTM engineer"; "engineering manager" keeps its word. */
export const titleForm = (phrase: string) => phrase.replace(/\bengineering$/, "engineer");

export type QueryAlternative = { phrase: string; groups: string[][] };

const singular = (word: string) =>
  word.length > 3 && word.endsWith("s") && !/(?:ss|us|is|ics|sales)$/.test(word) ? word.slice(0, -1) : word;

/** Short words must match a whole word; longer ones may be a word start. "sales" must not find "Salesforce". */
const needle = (term: string) => ` ${term}${term.length <= 3 || term === "sales" ? " " : ""}`;

export function parseQueryMatch(q: string): QueryAlternative[] {
  const alternatives: QueryAlternative[] = [];
  let terms = 0;
  for (const part of q.split(/\s+or\s+|[,;|]/i)) {
    let rest = ` ${normalizeWords(part)} `;
    const phrase = rest.trim().split(" ").filter((word, index, all) =>
      !FILLER.has(word) || (index > 0 && index < all.length - 1 && !FILLER.has(all[index - 1]))
    ).join(" ");
    const groups: string[][] = [];
    for (const names of SYNONYMS) {
      const hit = [...names].sort((a, b) => b.length - a.length)
        .find((name) => rest.includes(` ${name} `) || rest.includes(` ${name}s `));
      if (!hit) continue;
      groups.push(names.map(needle));
      rest = rest.replace(rest.includes(` ${hit} `) ? ` ${hit} ` : ` ${hit}s `, " ");
    }
    const words = titleForm(rest.trim()).split(" ");
    for (const word of words) {
      if (word && !FILLER.has(word)) groups.push([needle(singular(word))]);
    }
    const size = groups.slice(0, 8).flat().length;
    if (!groups.length || terms + size > MAX_TERMS) continue;
    terms += size;
    alternatives.push({ phrase, groups: groups.slice(0, 8) });
  }
  return alternatives;
}

/**
 * Terms go into the SQL text because D1 allows only 100 bound values. They hold
 * letters, digits and spaces only (normalizeWords), and this refuses the rest.
 */
function literal(term: string) {
  if (!/^[\p{L}\p{N} ]+$/u.test(term)) throw new Error("Unsafe search term.");
  return `'${term}'`;
}

function groupsSql(haystack: string, alternatives: QueryAlternative[]) {
  return alternatives.map(({ groups }) => `(${groups.map((terms) =>
    `(${terms.map((term) => `instr(${haystack}, ${literal(term)}) > 0`).join(" OR ")})`
  ).join(" AND ")})`).join(" OR ");
}

const longestWord = (term: string) =>
  term.trim().split(" ").reduce((longest, word) => (word.length > longest.length ? word : longest), "");

/**
 * Whether a job's text holds the words. Written so that each job costs little:
 * one test for the longest word of each term drops nearly every job, and only
 * the rest get the slow clean-up of their punctuation. LIMIT 1 keeps SQLite from
 * copying the text expression into every term, which made a search with 12
 * terms 10 times slower.
 */
export function matchSql(text: string, alternatives: QueryAlternative[]) {
  const roughly = alternatives.map((alternative) => ({ ...alternative, groups: alternative.groups.map((terms) => terms.map(longestWord)) }));
  return `EXISTS (SELECT 1 FROM (SELECT LOWER(${text}) AS lowered LIMIT 1) WHERE (${groupsSql("lowered", roughly)})
    AND EXISTS (SELECT 1 FROM (SELECT ${spacedSql("lowered")} AS words LIMIT 1) WHERE ${groupsSql("words", alternatives)}))`;
}

/**
 * The same question for the word index (job_words). It must never miss a job that
 * matchSql finds, so it looks for word starts in the whole text, not only in the title.
 */
export function wordIndexQuery(alternatives: QueryAlternative[]) {
  return alternatives.map(({ groups }) => `(${groups.map((terms) =>
    `(${terms.map((term) => `"${literal(term).slice(1, -1).trim()}" *`).join(" OR ")})`
  ).join(" AND ")})`).join(" OR ");
}

/** 0: the words are the company's name. 1: the title holds them exactly. 2: it holds all ideas. 3: other fields matched. */
export function rankSql(title: string, companyName: string, alternatives: QueryAlternative[]) {
  const company = alternatives.map(({ phrase }) => `company_words = ${literal(` ${phrase} `)}`).join(" OR ");
  const exact = alternatives.map(({ phrase }) => `instr(title_words, ${literal(` ${titleForm(phrase)}`)}) > 0`).join(" OR ");
  return `(SELECT CASE WHEN ${company} THEN 0 WHEN ${exact} THEN 1 WHEN ${groupsSql("title_words", alternatives)} THEN 2 ELSE 3 END
    FROM (SELECT ${normalizedSql(title)} AS title_words, ${normalizedSql(companyName)} AS company_words LIMIT 1))`;
}

/** True when the title holds the words of one of these names, in any order. */
export function holdsTitle(title: string, names: string[]) {
  const words = ` ${normalizeWords(title)} `;
  return names.flatMap((name) => parseQueryMatch(name)).some(({ groups }) => groups.every((terms) => terms.some((term) => words.includes(term))));
}
