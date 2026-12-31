import { PER_COMPANY, spreadCompanies } from "./spread-companies";
import { holdsTitle, normalizeWords, parseQueryMatch, titleForm } from "./job-query-match";
import { RECENT_RAISE_DAYS, type JobSearchInput } from "./job-search";
import {
  companyFit, mixRankings, nearestAllowed, readMeaning,
  type JobVectors, type MatchedBy, type MeaningModel, type SearchPlan, type VectorCache,
} from "./meaning-search";
import { guessRoleOrTopic, titlesForField, titlesIn, widenFields, widenTopic } from "./search-guide";
import { PAY_UNKNOWN } from "./pay-range";
import { yearsThatFit } from "./my-years";
import { findPlaces, placeCountry } from "./places";
import { similarities } from "./vectors";

/**
 * One search for people and for agents. It reads a sentence in this order:
 * rules (place, pay, stage, dates, company field), then the words in job
 * titles, and only then the meaning. When nothing fits, it says so and gives
 * the closest jobs, each with the reason why it is not a full match.
 */
export type FindContext = {
  database: D1Database;
  /** Null when the search by meaning is off. */
  model: MeaningModel | null;
  cache: VectorCache;
  plan: (query: JobSearchInput, columns: string) => Promise<SearchPlan>;
  count: (query: JobSearchInput) => Promise<number>;
  /** Is there one? Much less work than a count. */
  any?: (query: JobSearchInput) => Promise<boolean>;
};

export type FindOptions = {
  /** The whole sentence as it was typed. */
  sentence: string | null;
  /** True for agents: also return jobs with a close meaning whose titles do not hold the words. */
  addCloseMeaning: boolean;
  /** Look back this many days when the default period gives nothing. */
  widerPeriodDays?: number;
};

export type ReadPart = { name: string; label: string };
export type FoundJob = {
  id: string; matchedBy?: MatchedBy;
  /** The company is not clearly in the field that was asked. */
  unsureField?: boolean;
  /** Everything fits, but the job is older than the default period or has no posting date. */
  olderJob?: boolean;
  /** Tells the jobs of one company from the others; not a name to show. */
  company?: unknown;
  /** At a company in the field, with similar work, but older or with another title. */
  similarWork?: boolean;
  /** Everything fits, but we do not know the stage of the company. */
  unknownStage?: boolean;
};
export type FoundJobs = {
  jobs: FoundJob[];
  /** Jobs that fit everything that was asked. 0 when `jobs` holds only close ones. */
  total: number;
  /** How many jobs can be paged through; close jobs are one page. */
  reachable: number;
  /** Set when no job fits: one plain sentence for the person. */
  noMatch: string | null;
  /** Set when jobs fit only in a longer period than the default one. */
  widenedToDays: number | null;
  /** With `widenedToDays`: the jobs with that very title in the default period. */
  inDefaultPeriod?: number;
  /** Set when the titles found only resemble the one asked: jobs with that very title that break another rule. */
  sameTitle: FoundJob[] | null;
  /** What the sentence became, for the reader to check. */
  read: ReadPart[];
  /** The rules as they were read. A close job breaks at least one of them. */
  query: JobSearchInput;
  /** Jobs that fit but are older than the default period, or have no posting date. With `noMatch`, they come first. */
  older: number | null;
  /** Jobs that fit but state no pay, so a pay filter hides them. */
  withoutPay: number | null;
  /** Jobs that fit all else but are hidden because they state no pay or no years. */
  unstated: number | null;
  /** Jobs that fit, at companies whose stage we do not know. A stage filter would hide them. */
  withoutStage: number | null;
  warnings: string[];
};

type Understood = {
  query: JobSearchInput;
  /** Titles that the guide gave for a sentence; the first group fits best. */
  guessed: { first: string[]; second: string[] } | null;
  wish: string | null;
  topic: string | null;
  /** Only the company's field was asked, not a kind of work. */
  topicOnly: boolean;
  /** One word that is no title, company, place or field that we know. */
  unknownWord?: string;
  warnings: string[];
};

/** Enough to rank by company field; the count itself is always exact. */
const RANKED_JOBS = 1_000;
const TOPIC_JOBS = 100;
const CLOSE_JOBS = 100;
const CLOSE_ENOUGH = 0;
/** Fewer jobs with the exact title than this in two weeks: look at one month. */
const FEW_TITLES = 3;
/** A company with more matches than this could fill a whole page alone. */
const MANY_JOBS = 20;
const SAME_TITLE_ROWS = 30;
/** More than any other part of the score. */
const SURE_FIRST = 10;
/** A posting that is open for longer is often not a real opening, so it is no substitute. */
const SIMILAR_DAYS = 120;
/** How much less close than the jobs with the title a similar job may be. */
const SIMILAR_WORK = 0.06;
/** With this many jobs that fit, weaker ones only make the answer longer. */
const ENOUGH_JOBS = 5;
const SAME_TITLE_JOBS = 3;
/** With this, the second job of a company comes after the first job of a slightly less close one. */
const NEXT_JOB_OF_COMPANY = 0.02;

const noWish = (query: JobSearchInput): JobSearchInput => ({ ...query, q: null, rankText: null, topic: null, wish: null, wordsIn: "all" });

/** Only this one filter, on all open and closed jobs: does the name exist here at all? */
const only = (query: JobSearchInput, part: Partial<JobSearchInput>): JobSearchInput => ({
  ...noWish(query), status: "all", company: null, sector: null, roleFamily: null, location: null, country: null, remoteStatus: null,
  hasPay: false, employmentType: null, orEmploymentType: null, provider: null, investor: null, newSince: null, postedSince: null, stage: null, raisedSince: null, visa: null,
  hideNoSponsorship: false, hideUsPersonsOnly: false, myYears: null, maxYears: null, includeUnstated: false, unstatedOnly: undefined, minPay: null, maxPay: null, entryLevel: false, excludeCompanies: [], postingKind: null, ...part,
});

/** A longer list of ids costs more than it saves. */
const KNOWN_IDS = 2_000;

/**
 * When a search finds little, it asks again with one rule less, up to 10 times.
 * The words stay the same, and to compare them means reading every open job. So
 * the first question over all dates keeps the ids of the jobs with these words,
 * and the next ones look only at those. A question with a date reads few jobs.
 */
function matchWordsOnce(context: FindContext): FindContext {
  const known = new Map<string, Promise<string[] | null>>();
  const read = async (query: JobSearchInput) => {
    const { idsSql, bindings } = await context.plan(only(query, { q: query.q, wordsIn: query.wordsIn, status: "verified_open" }), "jobs.id");
    const ids = (await context.database.prepare(`${idsSql} LIMIT ${KNOWN_IDS + 1}`).bind(...bindings).all<{ id: string }>()).results.map(({ id }) => id);
    return ids.length > KNOWN_IDS ? null : ids;
  };
  const smaller = async (query: JobSearchInput) => {
    if (!query.q || query.jobIds || query.status !== "verified_open") return query;
    const key = `${query.wordsIn || "all"}:${query.q}`;
    if (!known.has(key) && !query.postedSince) known.set(key, read(query));
    const jobIds = await known.get(key);
    return jobIds ? { ...query, q: null, jobIds } : query;
  };
  return {
    ...context,
    plan: async (query, columns) => context.plan(await smaller(query), columns),
    count: async (query) => context.count(await smaller(query)),
  };
}

async function understand(context: FindContext, asked: JobSearchInput): Promise<Understood> {
  const query = { ...asked };
  const warnings: string[] = [];
  let wish = query.wish || null;
  const any = context.any || (async (one: JobSearchInput) => await context.count(one) > 0);
  const [placeKnown, companyKnown] = await Promise.all([
    query.guessedLocation && query.location ? any(only(query, { location: query.location })) : true,
    query.guessedCompany && query.company ? any(only(query, { company: query.company })) : true,
  ]);
  const fitsTitle = query.q ? await any(only(query, { q: query.q, wordsIn: "title_and_company" })) : false;
  // "nurse in Tulsa" and "in tulsa" ask for a place that we do not have; "fix bugs in websites" does not.
  if (!placeKnown && query.q && !fitsTitle && !/^[A-Z]/.test(query.location!)) {
    wish = [wish || query.q, "in", query.location].join(" ");
    query.location = null;
  }
  if (!companyKnown) {
    warnings.push(`We have no company with the name “${query.company}”, so these results are from other companies.`);
    query.company = null;
  }

  const understood = { query, guessed: null, wish, topic: query.topic || null, warnings };
  // "sales jobs" is a smaller group than the work field GTM, which also holds marketing.
  const field = query.familyFromWords && !query.q ? titlesForField(query.rankText) : null;
  if (field) return { ...understood, query: { ...query, q: field, wordsIn: "title", roleFamily: null }, topicOnly: false };
  const plainTopic = Boolean(query.topic) && !query.roleFamily && (!query.q || query.q === query.topic);
  if (plainTopic || !query.q) return { ...understood, topicOnly: plainTopic };
  // The names of whole fields first: "writing" is in few titles, "writer" is in many.
  const widened = widenFields(query.q);
  const named = widened !== query.q ? widened : fitsTitle ? null : titlesIn(query.q).join(" or ");
  if (named) return { ...understood, query: { ...query, q: named, rankText: named, wordsIn: "title" }, topicOnly: false };
  if (fitsTitle || !context.model) return { ...understood, topicOnly: false };

  // No title holds these words, so the sentence describes the work or the company.
  const sentence = wish || query.q;
  const meaning = await readMeaning(context.database, context.model, context.cache, [sentence]);
  if (!meaning) return { ...understood, topicOnly: false };
  const guess = guessRoleOrTopic(sentence, meaning.wishes[0]);
  if (guess.kind === "unknown") return { ...understood, topicOnly: false, unknownWord: sentence };
  if (guess.kind === "topic") {
    return { ...understood, query: { ...query, q: null, rankText: null }, wish: sentence, topic: query.topic || sentence, topicOnly: !query.roleFamily };
  }
  return {
    query: { ...query, q: [...guess.first, ...guess.second].join(" or "), wordsIn: "title", rankText: null },
    guessed: guess, wish: sentence, topic: query.topic || null, topicOnly: false, warnings,
  };
}

/** True when a title on this page holds the words side by side: "GTM engineer", not "GTM Program Manager, Legal Engineering". */
const holdsPhrase = (titles: string[], q: string) => {
  const phrases = parseQueryMatch(q).map(({ phrase }) => ` ${titleForm(phrase)}`);
  return titles.some((title) => phrases.some((phrase) => ` ${normalizeWords(title)}`.includes(phrase)));
};

const MIXED_JOBS = 100;
type OpenJob = { id: string; company: string; family: string; paid: number; raised: string | null; total: number };

/**
 * "The best jobs this week" names no work, so no job is a better match than another.
 * This gives a mix: different companies and kinds of work, with a recent raise,
 * stated pay and startup work (not shop or warehouse shifts) first, then the newest.
 */
function mixOfJobs(rows: OpenJob[]) {
  const recent = daysBefore(RECENT_RAISE_DAYS).slice(0, 10);
  const left = rows.map((job, position) => ({
    job, score: (job.family === "Other" ? -2 : 0) + (job.paid ? 0.5 : 0) + ((job.raised || "") >= recent ? 1 : 0) - position / rows.length,
  }));
  const picked: string[] = [];
  const companies = new Map<string, number>();
  const families = new Map<string, number>();
  while (left.length && picked.length < MIXED_JOBS) {
    let best = 0;
    let bestScore = -Infinity;
    left.forEach(({ job, score }, at) => {
      const now = score - 4 * (companies.get(job.company) || 0) - 0.4 * (families.get(job.family) || 0);
      if (now > bestScore) [best, bestScore] = [at, now];
    });
    const [{ job }] = left.splice(best, 1);
    companies.set(job.company, (companies.get(job.company) || 0) + 1);
    families.set(job.family, (families.get(job.family) || 0) + 1);
    picked.push(job.id);
  }
  return picked;
}

const namesNoWork = ({ query, guessed, topic }: Understood) =>
  !guessed && !topic && !query.q && !query.roleFamily && !query.company && query.sort === "newest_match";

type Ranked = { jobs: FoundJob[]; total: number; reachable: number; exactTitle?: boolean; exactJobs?: number; noneSure?: boolean;
  /** Similar work at companies in the field, any age. Set when too few jobs fit. */
  similar?: FoundJob[] };

async function rank(context: FindContext, understood: Understood, query: JobSearchInput, options: FindOptions): Promise<Ranked> {
  const { database, plan, cache, model } = context;
  const { guessed, wish, topic, topicOnly } = understood;
  const best = query.sort === "newest_match";
  /** With my_years 0, the jobs that state 0 years come first; each part keeps its order. */
  const zeroFirst = async (groups: FoundJob[][]) => {
    if (query.myYears !== 0 || !best) return groups;
    const { dataSql, bindings } = await plan(only(query, { jobIds: groups.flat().map(({ id }) => id), myYears: 0 }), "jobs.id, jobs.min_years AS years");
    const rows = (await database.prepare(dataSql).bind(...bindings, RANKED_JOBS, 0).all<{ id: string; years: number }>()).results;
    const zero = new Set(rows.filter(({ years }) => years === 0).map(({ id }) => id));
    return [...groups.map((group) => group.filter(({ id }) => zero.has(id))), ...groups.map((group) => group.filter(({ id }) => !zero.has(id)))];
  };
  const page = async (jobs: FoundJob[], total = jobs.length): Promise<Ranked> => {
    const ordered = (await zeroFirst([jobs])).flat();
    return { jobs: ordered.slice(query.offset, query.offset + query.limit).map((job) => ({ ...job, company: companyOf(job.id) })), total, reachable: ordered.length };
  };
  // The word search gives the company of a job; the numbers of the jobs know it for the rest.
  const companies = new Map<string, unknown>();
  let companyOf = (id: string) => companies.get(id) ?? id;
  const knowCompanies = ({ companies: known }: JobVectors, place: Map<string, number>) => {
    if (!known) return;
    const names = new Map<number, unknown>();
    for (const [id, company] of companies) if (place.has(id)) names.set(known[place.get(id)!], company);
    companyOf = (id) => {
      const company = known[place.get(id) ?? -1];
      return companies.get(id) ?? names.get(company) ?? company ?? id;
    };
  };
  /** One page of a list by best match, first group first, without one company in every place. */
  const spreadPage = async (groups: FoundJob[][], total?: number, many?: number): Promise<Ranked> => {
    const jobs = spreadCompanies(await zeroFirst(groups), ({ id }) => companyOf(id), query.offset + query.limit, many);
    return { jobs: jobs.slice(query.offset, query.offset + query.limit).map((job) => ({ ...job, company: companyOf(job.id) })), total: total ?? jobs.length, reachable: jobs.length };
  };
  const byWords = async (limit = query.limit, offset = query.offset) => {
    const { dataSql, bindings } = await plan(query, "jobs.id, jobs.title, jobs.company_id AS company, companies.name AS companyName, jobs.role_family AS family, COUNT(*) OVER () AS total");
    const rows = (await database.prepare(dataSql).bind(...bindings, limit, offset).all<{ id: string; title: string; company: string; companyName: string; family: string; total: number }>()).results;
    for (const { id, company } of rows) companies.set(id, company);
    return { rows, total: rows.length || !offset ? Number(rows[0]?.total || 0) : await context.count(query) };
  };
  const inOrder = async (): Promise<Ranked> => {
    if (best && query.offset + query.limit <= RANKED_JOBS) {
      const { rows, total } = await byWords(RANKED_JOBS, 0);
      const exact = new Set(query.q ? rows.filter(({ title }) => holdsPhrase([title], query.q!)).map(({ id }) => id) : []);
      const { jobs } = await spreadPage([rows.filter(({ id }) => exact.has(id)), rows.filter(({ id }) => !exact.has(id))].map((group) => group.map(({ id }) => ({ id }))));
      return { jobs, total, reachable: total, exactTitle: !query.q || exact.size > 0 };
    }
    const { rows, total } = await byWords();
    return { jobs: rows.map(({ id }) => ({ id })), total, reachable: total, exactTitle: !best || !query.q || holdsPhrase(rows.map(({ title }) => title), query.q) };
  };

  if (namesNoWork(understood)) {
    const { dataSql, bindings } = await plan(query, `jobs.id, jobs.company_id AS company, jobs.role_family AS family,
      jobs.compensation NOT IN ('${PAY_UNKNOWN}', '') AS paid, companies.latest_funding_date AS raised, COUNT(*) OVER () AS total`);
    const rows = (await database.prepare(dataSql).bind(...bindings, RANKED_JOBS, 0).all<OpenJob>()).results;
    return page(mixOfJobs(rows).map((id) => ({ id })), Number(rows[0]?.total || 0));
  }
  if (!best && !topic) return inOrder();
  if (guessed || topic) {
    const work = topicOnly ? null : guessed ? wish || query.q! : query.q || query.rankText;
    const texts = [work, topic ? `a company in ${topic}` : null].filter((text) => text !== null);
    const meaning = await readMeaning(database, model, cache, texts);
    if (!meaning) return inOrder();
    const { vectors, wishes } = meaning;
    const place = new Map(vectors.ids.map((id, index) => [id, index]));
    const field = topic ? companyFit(widenTopic(wishes[wishes.length - 1]), vectors) : null;
    const fit = field?.scores;
    const sure = (id: string) => !field || field.scores[place.get(id) ?? -1] >= field.close;
    if (topicOnly) {
      // Jobs at the closest companies, a few per company, mixed with the jobs that hold the words.
      const seen = new Map<number, number>();
      const near = similarities(wishes[0], vectors.values);
      const scores = Float32Array.from(fit!, (score, job) => score + near[job]);
      const order = Uint32Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]);
      for (const job of order) {
        const company = vectors.companies?.[job] ?? job;
        const before = seen.get(company) || 0;
        seen.set(company, before + 1);
        scores[job] -= before * NEXT_JOB_OF_COMPANY;
      }
      const [closest, words] = await Promise.all([
        nearestAllowed(database, await plan(noWish(query), "jobs.id"), scores, vectors),
        plan({ ...query, q: topic, rankText: topic, wordsIn: "all", sort: "newest_match" }, "jobs.id, jobs.title").then(({ dataSql, bindings }) =>
          database.prepare(dataSql).bind(...bindings, TOPIC_JOBS, 0).all<{ id: string; title: string }>()),
      ]);
      knowCompanies(vectors, place);
      const mixed: FoundJob[] = mixRankings(words.results.map((job) => job.id), closest).slice(0, TOPIC_JOBS)
        .map((job) => (job.matchedBy === "meaning" && !sure(job.id) ? { ...job, unsureField: true } : job));
      if (best) {
        const inTitle = new Set(words.results.filter((job) => holdsTitle(job.title, [topic!])).map((job) => job.id));
        const clear = (job: FoundJob) => inTitle.has(job.id) || sure(job.id);
        return page([...mixed.filter(clear), ...mixed.filter((job) => !clear(job))]);
      }
      const { dataSql, bindings } = await plan({ ...noWish(query), jobIds: mixed.map((job) => job.id) }, "jobs.id");
      const sorted = await database.prepare(dataSql).bind(...bindings, TOPIC_JOBS, 0).all<{ id: string }>();
      return page(sorted.results);
    }
    const { rows, total } = await byWords(RANKED_JOBS, 0);
    const near = work ? similarities(wishes[0], vectors.values) : null;
    const score = (job: { id: string; title: string }, position: number) => {
      const at = place.get(job.id);
      const role = guessed ? (holdsTitle(job.title, guessed.first) ? 0.5 : 0.42) : (holds.has(job.id) ? 0.2 : 0) + (phrase && normalizeWords(job.title).includes(phrase) ? 0.1 : 0) - position / 1e6;
      return role + (at === undefined ? 0 : (guessed ? near?.[at] || 0 : 0) + (fit?.[at] || 0));
    };
    const holds = new Set(guessed || !query.q ? [] : rows.filter((job) => holdsTitle(job.title, [query.q!])).map((job) => job.id));
    const phrase = guessed || !query.q ? "" : normalizeWords(query.q);
    // With another sort (newest, for example) that order stays; only the companies in the field come first.
    const ranked = rows.map((job, position) => ({ id: job.id, score: (best ? score(job, position) : 0) + (sure(job.id) ? SURE_FIRST : 0) })).sort((a, b) => b.score - a.score);
    const sureCount = field ? ranked.filter(({ id }) => sure(id)).length : total;
    knowCompanies(vectors, place);
    let similar: FoundJob[] | undefined;
    if (field && near && best && !query.offset && sureCount < query.limit) {
      // Similar work at a company in the field helps more than the exact title at any other company.
      const shown = new Set(ranked.filter(({ id }) => sure(id)).map(({ id }) => id));
      const known = rows.filter(({ id }) => place.has(id)).map(({ id }) => near[place.get(id)!]);
      const enough = known.length ? known.reduce((sum, value) => sum + value, 0) / known.length - SIMILAR_WORK : 1;
      const scores = near.map((value, at) => (field.scores[at] >= field.close && value >= enough ? value : -1));
      const families = new Map<string, number>();
      for (const { family } of rows) families.set(family, (families.get(family) || 0) + 1);
      const roleFamily = [...families].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      const limits = await plan(noWish({ ...query, roleFamily, ...(query.usedDefaultPeriod ? { postedSince: daysBefore(SIMILAR_DAYS) } : {}) }), "jobs.id");
      similar = (await nearestAllowed(database, limits, scores, vectors)).filter((id) => scores[place.get(id)!] > 0 && !shown.has(id))
        .slice(0, query.limit).map((id) => ({ id, matchedBy: "meaning", similarWork: true, company: companyOf(id) }));
    }
    const found = ranked.map(({ id }): FoundJob => ({ id, matchedBy: guessed ? "meaning" : "words", ...(sure(id) ? {} : { unsureField: true }) }));
    const spread = best ? await spreadPage([found.filter(({ id }) => sure(id)), found.filter(({ id }) => !sure(id))], sureCount, topic ? MANY_JOBS : 0) : await page(found, sureCount);
    return {
      similar,
      // In a field the right company is the match, so many jobs of a small company may stay.
      ...spread,
      exactTitle: Boolean(guessed) || !query.q || holdsPhrase(rows.map((job) => job.title), query.q),
      // Jobs of the right kind, but none at a company that is clearly in the field: that is no match.
      noneSure: Boolean(topic) && rows.length > 0 && !rows.some((job) => sure(job.id)),
    };
  }
  const words = wish || query.rankText;
  const meaning = options.addCloseMeaning && words ? await readMeaning(database, model, cache, [words]) : null;
  if (meaning) {
    // "music" or "education" is a subject: there the right company is part of the match, as in a field.
    const many = query.q && !namesRole(query) ? MANY_JOBS : 0;
    const near = similarities(meaning.wishes[0], meaning.vectors.values);
    const place = new Map(meaning.vectors.ids.map((id, index) => [id, index]));
    const [{ rows, total }, limits] = await Promise.all([
      byWords(best ? RANKED_JOBS : CLOSE_JOBS, 0).then(({ rows: all, total: count }) =>
        ({ rows: spreadCompanies([all], ({ company }) => company, CLOSE_JOBS, many).slice(0, CLOSE_JOBS), total: count })), plan(noWish({ ...query, roleFamily: query.familyFromWords ? null : query.roleFamily }), "jobs.id"),
    ]);
    const closest = await nearestAllowed(database, limits, near, meaning.vectors);
    // "Notion" fits only the name of one company: the request names the company, so it keeps all places.
    if (query.q && rows.length && rows.every((job) => holdsTitle(job.companyName, [query.q!]) && !holdsTitle(job.title, [query.q!]))) return inOrder();
    // A job without the words must be as close to them as the jobs whose titles hold them.
    const inWords = new Set(rows.map((job) => job.id));
    const alternatives = [query.q || words!];
    const known = rows.filter((job) => place.has(job.id) && holdsTitle(job.title, alternatives)).map((job) => near[place.get(job.id)!]);
    if (query.q && known.length < FEW_TITLES) {
      // One or two titles are no measure, so jobs with that title in any place are the measure.
      const { dataSql, bindings } = await plan(only(query, { q: query.q, wordsIn: "title", status: "verified_open", rankText: query.q, sort: "newest_match" }), "jobs.id, jobs.title");
      const anywhere = (await database.prepare(dataSql).bind(...bindings, SAME_TITLE_ROWS, 0).all<{ id: string; title: string }>()).results;
      known.push(...anywhere.filter((job) => place.has(job.id) && !inWords.has(job.id)).map((job) => near[place.get(job.id)!]));
    }
    const enough = known.length ? known.reduce((sum, score) => sum + score, 0) / known.length - CLOSE_ENOUGH : -1;
    const mixed = mixRankings(rows.map((job) => job.id), closest).filter(({ id }) => inWords.has(id) || near[place.get(id)!] >= enough);
    // Titles that hold the words side by side come first; the mix keeps its order inside both groups.
    const exact = new Set(query.q ? rows.filter((job) => holdsPhrase([job.title], query.q!)).map((job) => job.id) : []);
    knowCompanies(meaning.vectors, place);
    return { ...await spreadPage([mixed.filter(({ id }) => exact.has(id)), mixed.filter(({ id }) => !exact.has(id))], total, many), total, exactTitle: !query.q || exact.size > 0, exactJobs: query.q ? exact.size : undefined };
  }
  return inOrder();
}

/** "product manager" or a work field, not a subject such as "spacecraft". */
const namesRole = ({ q, roleFamily }: JobSearchInput) => Boolean(roleFamily || (q && titlesIn(q).length));

/** Fills a page: first jobs of companies that it shows fewer than three times, then the others. */
function addJobs(jobs: FoundJob[], more: FoundJob[], limit: number) {
  const fresh = more.filter(({ id }) => !jobs.some((job) => job.id === id));
  const later: FoundJob[] = [];
  for (const job of fresh) {
    if (jobs.filter(({ company }) => company === job.company).length >= PER_COMPANY) later.push(job);
    else if (jobs.length < limit) jobs.push(job);
  }
  jobs.push(...later.slice(0, Math.max(0, limit - jobs.length)));
}

const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso));
const daysBefore = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString();
const COUNTRIES: Record<string, string> = { us: "in the US", ca: "in Canada", not_stated: "with no country stated" };

function myYearsLabel(years: number) {
  const { from, to } = yearsThatFit(years);
  if (to === null) return `jobs that ask for ${from} years or more`;
  return `jobs that ask for ${from} to ${to} ${to === 1 ? "year" : "years"}`;
}

function describe({ query, guessed, topic, topicOnly }: Understood, asked: JobSearchInput): ReadPart[] {
  const parts: Array<[string, string | null | false | undefined]> = [
    ["role", guessed ? [...guessed.first, ...guessed.second].slice(0, 4).join(", ")
      : asked.familyFromWords && !asked.q ? `${asked.rankText} jobs`
        : topicOnly ? null : query.q && query.roleFamily ? asked.rankText : (query.q && widenFields(asked.q || "") === query.q ? asked.q : query.q) || (query.roleFamily && `${query.roleFamily} jobs`)],
    ["field", topic && `companies close to “${topic.replace(/^(?:makes?|builds?|building|does|do|develops?|uses?|works? (?:on|in|with))\s+/i, "")}”`],
    ["location", query.location && `in ${query.location}`],
    ["country", query.country && COUNTRIES[query.country]],
    ["company", query.company && `at ${query.company}`],
    ["stage", query.stage && (/^early$/i.test(query.stage) ? "Seed or Series A" : /^unknown$/i.test(query.stage) ? "company stage not known" : query.stage)],
    ["raised", query.raisedSince && `at companies that raised money since ${day(query.raisedSince)}`],
    ["min_pay", query.minPay && query.maxPay ? `$${query.minPay}K to $${query.maxPay}K a year` : query.minPay ? `$${query.minPay}K or more a year` : null],
    ["max_pay", query.maxPay && !query.minPay ? `up to $${query.maxPay}K a year` : null],
    ["remote", query.remoteStatus],
    ["type", [query.employmentType, query.orEmploymentType].filter(Boolean).join(" or ")],
    ["entry_level", query.entryLevel && "first years of work"],
    ["my_years", query.myYears !== null && myYearsLabel(query.myYears)],
    ["max_years", query.maxYears !== null && !query.entryLevel && `up to ${query.maxYears} ${query.maxYears === 1 ? "year" : "years"} of experience`],
    ["visa", query.visa === "offered" && "visa sponsorship offered"],
    ["posted", query.postedSince && !query.usedDefaultPeriod && `posted since ${day(query.postedSince)}`],
    ["listed", query.newSince && `new here since ${day(query.newSince)}`],
    ["status", query.status === "verified_closed" && "closed jobs"],
  ];
  return parts.flatMap(([name, label]) => (label ? [{ name, label }] : []));
}

/**
 * One rule less at a time. An older job that is still open comes first, then the
 * rules that hide the most jobs by mistake; the place comes late. A person at the
 * start of a career cannot use a senior job, so that rule goes last.
 */
function smallerRules(query: JobSearchInput): Array<Partial<JobSearchInput>> {
  const anyAge = { postedSince: null, newSince: null };
  const samePlace = { stage: null, raisedSince: null, minPay: null, maxPay: null, myYears: null, maxYears: null, ...anyAge };
  const places = findPlaces(query.location)?.filter(({ label }) => label !== "Remote") || [];
  const countries = new Set(places.map(({ label }) => placeCountry(label)));
  const country = countries.size === 1 && !query.country ? [...countries][0] : query.country;
  const steps: Array<Partial<JobSearchInput>> = [
    ...(query.postedSince || query.newSince ? [anyAge] : []),
    ...(query.stage ? [{ stage: null }] : []),
    ...(query.raisedSince ? [{ raisedSince: null }] : []),
    ...(query.minPay || query.maxPay ? [{ minPay: null, maxPay: null }] : []),
    ...(query.myYears !== null || query.maxYears !== null ? [{ myYears: null, maxYears: null }] : []),
    samePlace,
    ...(query.employmentType ? [{ ...samePlace, employmentType: null, orEmploymentType: null }] : []),
    ...(query.location && query.remoteStatus ? [{ ...samePlace, remoteStatus: null }] : []),
    ...(query.location && !query.remoteStatus ? [{ location: null, remoteStatus: "Remote" }, { ...samePlace, location: null, remoteStatus: "Remote" }] : []),
    ...(query.location ? [{ location: null, country }, { ...samePlace, location: null, country }, { ...samePlace, location: null }] : []),
    ...(query.country && query.remoteStatus ? [{ ...samePlace, remoteStatus: null }] : []),
    { ...samePlace, location: null, country: null, remoteStatus: null, employmentType: null, orEmploymentType: null },
  ];
  return query.entryLevel ? [...steps, ...steps.map((step) => ({ ...step, entryLevel: false }))] : steps;
}

export async function findJobs(given: FindContext, asked: JobSearchInput, options: FindOptions): Promise<FoundJobs> {
  const context = matchWordsOnce(given);
  const understood = await understand(context, asked);
  const { query, warnings } = understood;
  const read = describe(understood, asked);
  if (namesNoWork(understood) && !query.offset) {
    warnings.push("No kind of work was named, so this is a mix of companies and kinds of work, with recent raises and stated pay first. Name a job title or a place for a real match.");
  }
  const answer = (ranked: Ranked & { withoutStage?: number }, more: Partial<FoundJobs> = {}): FoundJobs =>
    ({ query, noMatch: null, widenedToDays: null, sameTitle: null, older: null, read, withoutPay: null, unstated: null, withoutStage: null, warnings, ...ranked, ...more,
      jobs: ranked.jobs.map((job) => { const shown = { ...job }; delete shown.company; return shown; }) });
  if (understood.unknownWord) {
    return answer({ jobs: [], total: 0, reachable: 0 }, { noMatch: `No match: we have no job title, company or place with the word “${understood.unknownWord}”.` });
  }
  const older = async (shown: Ranked) => (query.usedDefaultPeriod && !understood.topicOnly
    ? await context.count({ ...query, postedSince: null }) - shown.total : null);
  const hiddenCounts = async (): Promise<{ withoutPay: number | null; unstated: number | null }> => {
    if (query.includeUnstated) return { withoutPay: null, unstated: null };
    const payAsked = Boolean(query.minPay || query.maxPay);
    const yearsAsked = query.myYears !== null;
    if (!payAsked && !yearsAsked) return { withoutPay: null, unstated: null };
    const withoutPay = payAsked ? context.count({ ...query, unstatedOnly: "pay" }) : Promise.resolve(null);
    const unstated = !payAsked || yearsAsked
      ? context.count({ ...query, unstatedOnly: "any" })
      : withoutPay;
    const [pay, all] = await Promise.all([withoutPay, unstated]);
    return { withoutPay: pay, unstated: all };
  };
  const countsFor = async (olderPromise: Promise<number | null> = Promise.resolve(null)) => {
    const [counts, olderCount] = await Promise.all([hiddenCounts(), olderPromise]);
    return { ...counts, older: olderCount };
  };

  /** Most companies have no known stage, so free places on the first page go to jobs that break no other rule. */
  const addUnknownStage = async (ranked: Ranked, rules: JobSearchInput) => {
    if (!query.stage || /^unknown$/i.test(query.stage) || /^bootstrapped$/i.test(query.stage)) return ranked;
    const unknown = { ...rules, stage: "unknown" };
    const free = query.offset ? 0 : query.limit - ranked.jobs.length;
    const [withoutStage, more] = await Promise.all([
      context.count(unknown), free > 0 ? rank(context, understood, unknown, { ...options, addCloseMeaning: false }) : null,
    ]);
    const jobs = [...ranked.jobs];
    addJobs(jobs, (more?.jobs || []).map((job) => ({ ...job, unknownStage: true })), jobs.length + Math.max(0, free));
    return { ...ranked, withoutStage, jobs };
  };
  /** Older jobs with the right title help more than new ones with another title, and similar work in the field more than any other company. */
  const fill = async <T extends Ranked>(ranked: T): Promise<T> => {
    if (query.offset || !query.q || ranked.total >= query.limit) return ranked;
    // "spacecraft or satellite" names a subject: new jobs with a close meaning are as good there as old ones with the word.
    const role = Boolean(understood.guessed) || widenFields(asked.q || "") !== asked.q || namesRole(query);
    if (!role && !understood.topic && (ranked.exactJobs ?? FEW_TITLES) >= FEW_TITLES) return ranked;
    const weak = ({ matchedBy, unsureField }: FoundJob) => unsureField || (!understood.guessed && matchedBy === "meaning");
    const jobs = ranked.jobs.filter((job) => !weak(job));
    const add = (more: FoundJob[]) => addJobs(jobs, more, query.limit);
    if (understood.topic) add(ranked.similar || []);
    else if (query.usedDefaultPeriod) {
      const rules = { ...query, postedSince: role ? null : daysBefore(SIMILAR_DAYS), wordsIn: "title" as const };
      add((await rank(context, understood, rules, { ...options, addCloseMeaning: false })).jobs.map((job) => ({ ...job, olderJob: true })));
    }
    if (jobs.length < ENOUGH_JOBS || !role) add(ranked.jobs.filter(weak));
    return { ...ranked, jobs, reachable: jobs.length };
  };
  const sameTitle = async (rules: JobSearchInput) => {
    const found: FoundJob[] = [];
    const elsewhere = [{ postedSince: null }, ...(rules.location ? [{ location: null, remoteStatus: "Remote" }, { location: null }] : [])];
    for (const change of elsewhere) {
      const { dataSql, bindings } = await context.plan({ ...rules, ...change }, "jobs.id, jobs.title");
      const rows = (await context.database.prepare(dataSql).bind(...bindings, SAME_TITLE_ROWS, 0).all<{ id: string; title: string }>()).results;
      for (const { id, title } of rows) {
        if (found.length < SAME_TITLE_JOBS && holdsPhrase([title], rules.q!) && !found.some((job) => job.id === id)) found.push({ id });
      }
      if (found.length >= SAME_TITLE_JOBS) break;
    }
    return found;
  };

  const strict = await rank(context, understood, query, options);
  // Two weeks with only loose titles are worse than one month with the exact title.
  const canWiden = query.usedDefaultPeriod && Boolean(options.widerPeriodDays);
  const fits = (ranked: Ranked) => ranked.total > 0 && !ranked.noneSure;
  const few = (strict.exactJobs ?? FEW_TITLES) < FEW_TITLES;
  if (fits(strict) && (!canWiden || (strict.exactTitle !== false && !few))) return answer(await addUnknownStage(await fill(strict), query), await countsFor(older(strict)));

  let last = query;
  if (canWiden && options.widerPeriodDays) {
    last = { ...query, postedSince: daysBefore(options.widerPeriodDays) };
    const wider = await rank(context, understood, last, options);
    if (fits(strict) && (wider.exactJobs || 0) <= (strict.exactJobs || 0) && (strict.exactTitle !== false || !wider.exactTitle)) {
      const [counts, same] = await Promise.all([
        countsFor(older(strict)),
        query.offset || strict.exactTitle !== false ? Promise.resolve(null) : sameTitle(last),
      ]);
      return answer(await addUnknownStage(await fill(strict), query), { ...counts, sameTitle: same });
    }
    if (fits(wider)) {
      const [counts, same] = await Promise.all([
        countsFor(older(wider)),
        query.offset || wider.exactTitle !== false ? Promise.resolve(null) : sameTitle(last),
      ]);
      return answer(await addUnknownStage(await fill(wider), last), { widenedToDays: options.widerPeriodDays, inDefaultPeriod: fits(strict) ? strict.exactJobs || 0 : 0, ...counts, sameTitle: same });
    }
  }

  if (query.offset > 0) return answer(strict);

  const close: FoundJob[] = [];
  const add = (jobs: FoundJob[]) => addJobs(close, jobs.map(({ id, company, unsureField, similarWork }) =>
    ({ id, company, ...(unsureField ? { unsureField } : {}), ...(similarWork ? { similarWork } : {}) })), query.limit);
  if (understood.topic && !understood.topicOnly) {
    add(strict.similar || []);
    // A company that is clearly in the field, in the right place, is closer than one that only meets the other rules.
    for (const change of smallerRules(last).filter((change) => !("location" in change || "country" in change))) {
      if (close.length >= query.limit) break;
      add((await rank(context, understood, { ...last, ...change }, { ...options, addCloseMeaning: false })).jobs.filter((job) => !job.unsureField));
    }
    if (strict.noneSure) add(strict.jobs);
  }
  for (const change of smallerRules(last)) {
    if (close.length >= query.limit) break;
    // Words only: a close meaning on top of a missing rule would be too far from the request.
    add((await rank(context, understood, { ...last, ...change }, { ...options, addCloseMeaning: false })).jobs);
  }
  // "No match" alone makes a reader stop, so jobs that are only older are named in the same sentence.
  const [onlyOlder, counts] = await Promise.all([
    last.usedDefaultPeriod && !understood.topic ? context.count({ ...last, postedSince: null, wordsIn: "title" }) : Promise.resolve(0),
    hiddenCounts(),
  ]);
  const what = read.filter(({ name }) => !["location", "posted"].includes(name)).map(({ label }) => label).join(", ");
  const where = last.location ? ` in ${last.location}` : "";
  const when = last.usedDefaultPeriod ? ` in the last ${options.widerPeriodDays} days` : last.postedSince ? ` since ${day(last.postedSince)}` : "";
  return answer({ jobs: close, total: 0, reachable: close.length }, {
    noMatch: `No match${where}${when}${what ? ` for: ${what}` : ""}.${onlyOlder
      ? ` But ${onlyOlder === 1 ? "1 open job fits everything else. It is" : `${onlyOlder.toLocaleString("en-US")} open jobs fit everything else. They are`} older or ${onlyOlder === 1 ? "has" : "have"} no posting date, and come${onlyOlder === 1 ? "s" : ""} first here.`
      : close.length ? " These jobs are the closest." : ""}`,
    older: onlyOlder || null,
    ...counts,
  });
}
