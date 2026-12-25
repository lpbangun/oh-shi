import { parseQueryMatch, normalizeWords, titleForm } from "./job-query-match";
import type { JobSearchInput } from "./job-search";
import {
  companyFit, mixRankings, nearestAllowed, readMeaning,
  type MatchedBy, type MeaningModel, type SearchPlan, type VectorCache,
} from "./meaning-search";
import { guessRoleOrTopic, titlesForField, widenTopic } from "./search-guide";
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
  /** Set when the titles found only resemble the one asked: jobs with that very title that break another rule. */
  sameTitle: FoundJob[] | null;
  /** What the sentence became, for the reader to check. */
  read: ReadPart[];
  /** The rules as they were read. A close job breaks at least one of them. */
  query: JobSearchInput;
  /** Jobs that fit but are older than the default period, or have no posting date. */
  older: number | null;
  /** Jobs that fit but state no pay, so a pay filter hides them. */
  withoutPay: number | null;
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
const CLOSE_ENOUGH = 0.03;
const SAME_TITLE_ROWS = 30;
const SAME_TITLE_JOBS = 3;
/** With this, the second job of a company comes after the first job of a slightly less close one. */
const NEXT_JOB_OF_COMPANY = 0.02;

const noWish = (query: JobSearchInput): JobSearchInput => ({ ...query, q: null, rankText: null, topic: null, wish: null, wordsIn: "all" });

/** Only this one filter, on all open and closed jobs: does the name exist here at all? */
const only = (query: JobSearchInput, part: Partial<JobSearchInput>): JobSearchInput => ({
  ...noWish(query), status: "all", company: null, sector: null, roleFamily: null, location: null, country: null, remoteStatus: null,
  hasPay: false, employmentType: null, provider: null, investor: null, newSince: null, postedSince: null, stage: null, visa: null,
  hideNoSponsorship: false, hideUsPersonsOnly: false, maxYears: null, minPay: null, entryLevel: false, excludeCompanies: [], postingKind: null, ...part,
});

async function understand(context: FindContext, asked: JobSearchInput): Promise<Understood> {
  const query = { ...asked };
  const warnings: string[] = [];
  let wish = query.wish || null;
  const [placeKnown, companyKnown] = await Promise.all([
    query.guessedLocation && query.location ? context.count(only(query, { location: query.location })) : 1,
    query.guessedCompany && query.company ? context.count(only(query, { company: query.company })) : 1,
  ]);
  const fitsTitle = query.q ? await context.count(only(query, { q: query.q, wordsIn: "title_and_company" })) : 0;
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
  if (plainTopic || !query.q || !context.model || fitsTitle) {
    return { ...understood, topicOnly: plainTopic };
  }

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

const holdsTitle = (title: string, names: string[]) => {
  const words = ` ${normalizeWords(title)} `;
  return names.flatMap((name) => parseQueryMatch(name)).some(({ groups }) => groups.every((terms) => terms.some((term) => words.includes(term))));
};

/** True when a title on this page holds the words side by side: "GTM engineer", not "GTM Program Manager, Legal Engineering". */
const holdsPhrase = (titles: string[], q: string) => {
  const phrases = parseQueryMatch(q).map(({ phrase }) => ` ${titleForm(phrase)}`);
  return titles.some((title) => phrases.some((phrase) => ` ${normalizeWords(title)}`.includes(phrase)));
};

type Ranked = { jobs: FoundJob[]; total: number; reachable: number; exactTitle?: boolean; noneSure?: boolean };

async function rank(context: FindContext, understood: Understood, query: JobSearchInput, options: FindOptions): Promise<Ranked> {
  const { database, plan, cache, model } = context;
  const { guessed, wish, topic, topicOnly } = understood;
  const best = query.sort === "newest_match";
  const page = (jobs: FoundJob[], total = jobs.length): Ranked =>
    ({ jobs: jobs.slice(query.offset, query.offset + query.limit), total, reachable: jobs.length });
  const byWords = async (limit = query.limit, offset = query.offset) => {
    const { dataSql, bindings } = await plan(query, "jobs.id, jobs.title, COUNT(*) OVER () AS total");
    const rows = (await database.prepare(dataSql).bind(...bindings, limit, offset).all<{ id: string; title: string; total: number }>()).results;
    return { rows, total: rows.length || !offset ? Number(rows[0]?.total || 0) : await context.count(query) };
  };
  const inOrder = async (): Promise<Ranked> => {
    const { rows, total } = await byWords();
    return { jobs: rows.map(({ id }) => ({ id })), total, reachable: total, exactTitle: !best || !query.q || holdsPhrase(rows.map(({ title }) => title), query.q) };
  };

  if (!best && !topic) return inOrder();
  if (guessed || topic) {
    const texts = [guessed ? wish || query.q! : null, topic ? `a company in ${topic}` : null].filter((text) => text !== null);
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
        plan({ ...query, q: topic, rankText: topic, wordsIn: "all", sort: "newest_match" }, "jobs.id").then(({ dataSql, bindings }) =>
          database.prepare(dataSql).bind(...bindings, TOPIC_JOBS, 0).all<{ id: string }>()),
      ]);
      const mixed: FoundJob[] = mixRankings(words.results.map((job) => job.id), closest).slice(0, TOPIC_JOBS)
        .map((job) => (job.matchedBy === "meaning" && !sure(job.id) ? { ...job, unsureField: true } : job));
      if (best) return page(mixed);
      const { dataSql, bindings } = await plan({ ...noWish(query), jobIds: mixed.map((job) => job.id) }, "jobs.id");
      const sorted = await database.prepare(dataSql).bind(...bindings, TOPIC_JOBS, 0).all<{ id: string }>();
      return page(sorted.results);
    }
    const { rows, total } = await byWords(RANKED_JOBS, 0);
    const near = guessed ? similarities(wishes[0], vectors.values) : null;
    const score = (job: { id: string; title: string }, position: number) => {
      const at = place.get(job.id);
      const role = guessed ? (holdsTitle(job.title, guessed.first) ? 0.5 : 0.42) : (holds.has(job.id) ? 0.2 : 0) + (phrase && normalizeWords(job.title).includes(phrase) ? 0.1 : 0) - position / 1e6;
      return role + (at === undefined ? 0 : (near?.[at] || 0) + (fit?.[at] || 0));
    };
    const holds = new Set(guessed || !query.q ? [] : rows.filter((job) => holdsTitle(job.title, [query.q!])).map((job) => job.id));
    const phrase = guessed || !query.q ? "" : normalizeWords(query.q);
    // With another sort (newest, for example) that order stays; only the companies in the field come first.
    const ranked = rows.map((job, position) => ({ id: job.id, score: best ? score(job, position) : Number(sure(job.id)) })).sort((a, b) => b.score - a.score);
    return {
      ...page(ranked.map(({ id }): FoundJob => ({ id, matchedBy: guessed ? "meaning" : "words", ...(sure(id) ? {} : { unsureField: true }) })), total),
      exactTitle: Boolean(guessed) || !query.q || holdsPhrase(rows.map((job) => job.title), query.q),
      // Jobs of the right kind, but none at a company that is clearly in the field: that is no match.
      noneSure: Boolean(topic) && rows.length > 0 && !rows.some((job) => sure(job.id)),
    };
  }
  const words = wish || query.rankText;
  const meaning = options.addCloseMeaning && words ? await readMeaning(database, model, cache, [words]) : null;
  if (meaning) {
    const near = similarities(meaning.wishes[0], meaning.vectors.values);
    const place = new Map(meaning.vectors.ids.map((id, index) => [id, index]));
    const [{ rows, total }, limits] = await Promise.all([
      byWords(CLOSE_JOBS, 0), plan(noWish({ ...query, roleFamily: query.familyFromWords ? null : query.roleFamily }), "jobs.id"),
    ]);
    const closest = await nearestAllowed(database, limits, near, meaning.vectors);
    // A job without the words must be as close to them as the jobs whose titles hold them.
    const alternatives = [query.q || words!];
    const known = rows.filter((job) => place.has(job.id) && holdsTitle(job.title, alternatives)).map((job) => near[place.get(job.id)!]);
    const enough = known.length ? known.reduce((sum, score) => sum + score, 0) / known.length - CLOSE_ENOUGH : -1;
    const inWords = new Set(rows.map((job) => job.id));
    const mixed = mixRankings(rows.map((job) => job.id), closest).filter(({ id }) => inWords.has(id) || near[place.get(id)!] >= enough);
    // Titles that hold the words side by side come first; the mix keeps its order inside both groups.
    const exact = new Set(query.q ? rows.filter((job) => holdsPhrase([job.title], query.q!)).map((job) => job.id) : []);
    const ordered = [...mixed.filter(({ id }) => exact.has(id)), ...mixed.filter(({ id }) => !exact.has(id))];
    return { ...page(ordered), total, exactTitle: !query.q || exact.size > 0 };
  }
  return inOrder();
}

const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso));
const daysBefore = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString();
const COUNTRIES: Record<string, string> = { us: "in the US", ca: "in Canada", not_stated: "with no country stated" };

function describe({ query, guessed, topic, topicOnly }: Understood, asked: JobSearchInput): ReadPart[] {
  const parts: Array<[string, string | null | false | undefined]> = [
    ["role", guessed ? [...guessed.first, ...guessed.second].slice(0, 4).join(", ")
      : asked.familyFromWords && !asked.q ? `${asked.rankText} jobs`
        : topicOnly ? null : query.q && query.roleFamily ? asked.rankText : query.q || (query.roleFamily && `${query.roleFamily} jobs`)],
    ["field", topic && `companies close to “${topic.replace(/^(?:makes?|builds?|building|does|do|develops?|uses?|works? (?:on|in|with))\s+/i, "")}”`],
    ["location", query.location && `in ${query.location}`],
    ["country", query.country && COUNTRIES[query.country]],
    ["company", query.company && `at ${query.company}`],
    ["stage", query.stage && (/^early$/i.test(query.stage) ? "Seed or Series A" : /^unknown$/i.test(query.stage) ? "company stage not known" : query.stage)],
    ["min_pay", query.minPay ? `$${query.minPay}K or more a year` : null],
    ["remote", query.remoteStatus],
    ["type", query.employmentType],
    ["entry_level", query.entryLevel && "first years of work"],
    ["max_years", query.maxYears !== null && !query.entryLevel && `up to ${query.maxYears} years of experience`],
    ["visa", query.visa === "offered" && "visa sponsorship offered"],
    ["posted", query.postedSince && !query.usedDefaultPeriod && `posted since ${day(query.postedSince)}`],
    ["listed", query.newSince && `new here since ${day(query.newSince)}`],
    ["status", query.status === "verified_closed" && "closed jobs"],
  ];
  return parts.flatMap(([name, label]) => (label ? [{ name, label }] : []));
}

/** One rule less at a time. The rules that hide the most jobs by mistake come first, the place comes late. */
function smallerRules(query: JobSearchInput): Array<Partial<JobSearchInput>> {
  const anyAge = { postedSince: null, newSince: null };
  const samePlace = { stage: null, minPay: null, ...anyAge, entryLevel: false, maxYears: null };
  return [
    ...(query.stage ? [{ stage: null }] : []),
    ...(query.minPay ? [{ minPay: null }] : []),
    ...(query.postedSince || query.newSince ? [anyAge] : []),
    ...(query.entryLevel || query.maxYears !== null ? [{ entryLevel: false, maxYears: null }] : []),
    samePlace,
    ...(query.location && !query.remoteStatus ? [{ location: null, remoteStatus: "Remote" }] : []),
    ...(query.location ? [{ location: null }, { ...samePlace, location: null }] : []),
    { ...samePlace, location: null, remoteStatus: null, employmentType: null },
  ];
}

export async function findJobs(context: FindContext, asked: JobSearchInput, options: FindOptions): Promise<FoundJobs> {
  const understood = await understand(context, asked);
  const { query, warnings } = understood;
  const read = describe(understood, asked);
  const answer = (ranked: Ranked & { withoutStage?: number }, more: Partial<FoundJobs> = {}): FoundJobs =>
    ({ query, noMatch: null, widenedToDays: null, sameTitle: null, older: null, read, withoutPay: null, withoutStage: null, warnings, ...ranked, ...more });
  if (understood.unknownWord) {
    return answer({ jobs: [], total: 0, reachable: 0 }, { noMatch: `No match: we have no job title, company or place with the word “${understood.unknownWord}”.` });
  }
  const older = async (shown: Ranked) => (query.usedDefaultPeriod && !understood.topicOnly
    ? await context.count({ ...query, postedSince: null }) - shown.total : null);
  const withoutPay = async () => {
    if (!query.minPay) return null;
    const anyPay = { ...query, minPay: null };
    const [all, stated] = await Promise.all([context.count(anyPay), context.count({ ...anyPay, hasPay: true })]);
    return all - stated;
  };

  /** Most companies have no known stage, so free places on the first page go to jobs that break no other rule. */
  const addUnknownStage = async (ranked: Ranked, rules: JobSearchInput) => {
    if (!query.stage || /^unknown$/i.test(query.stage)) return ranked;
    const unknown = { ...rules, stage: "unknown" };
    const free = query.offset ? 0 : query.limit - ranked.jobs.length;
    const [withoutStage, more] = await Promise.all([
      context.count(unknown), free > 0 ? rank(context, understood, unknown, { ...options, addCloseMeaning: false }) : null,
    ]);
    return { ...ranked, withoutStage, jobs: [...ranked.jobs, ...(more?.jobs || []).slice(0, free).map((job) => ({ ...job, unknownStage: true }))] };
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
  if (fits(strict) && (!canWiden || strict.exactTitle !== false)) return answer(await addUnknownStage(strict, query), { withoutPay: await withoutPay(), older: await older(strict) });

  let last = query;
  if (canWiden && options.widerPeriodDays) {
    last = { ...query, postedSince: daysBefore(options.widerPeriodDays) };
    const wider = await rank(context, understood, last, options);
    if (fits(strict) && !wider.exactTitle) {
      return answer(await addUnknownStage(strict, query), { withoutPay: await withoutPay(), older: await older(strict), sameTitle: query.offset ? null : await sameTitle(last) });
    }
    if (fits(wider)) return answer(await addUnknownStage(wider, last), { widenedToDays: options.widerPeriodDays, withoutPay: await withoutPay(), older: await older(wider), sameTitle: query.offset || wider.exactTitle !== false ? null : await sameTitle(last) });
  }

  if (query.offset > 0) return answer(strict);

  const close: FoundJob[] = [];
  const add = (jobs: FoundJob[]) => {
    for (const { id, unsureField } of jobs) {
      if (close.length < query.limit && !close.some((job) => job.id === id)) close.push({ id, ...(unsureField ? { unsureField } : {}) });
    }
  };
  if (understood.topic && !understood.topicOnly) {
    // A company that is clearly in the field, in the right place, is closer than one that only meets the other rules.
    for (const change of smallerRules(last).filter((change) => !("location" in change))) {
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
  const what = read.filter(({ name }) => !["location", "posted"].includes(name)).map(({ label }) => label).join(", ");
  const where = last.location ? ` in ${last.location}` : "";
  const when = last.usedDefaultPeriod ? ` in the last ${options.widerPeriodDays} days` : last.postedSince ? ` since ${day(last.postedSince)}` : "";
  return answer({ jobs: close, total: 0, reachable: close.length }, {
    noMatch: `No match${where}${when}${what ? ` for: ${what}` : ""}.${close.length ? " These jobs are the closest." : ""}`,
    withoutPay: await withoutPay(),
  });
}
