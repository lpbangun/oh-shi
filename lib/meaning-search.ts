import { postingPlainText } from "./pay-range";
import { spreadCompanies } from "./spread-companies";
import { DIMENSIONS, packVector, similarities, unpackVectors } from "./vectors";

export { packVector };

/**
 * Search by meaning. A small Workers AI model turns each posting into 384
 * numbers; postings about the same work or field sit close together. It runs
 * only inside Cloudflare's free daily allowance: every call reserves its worst
 * case first, and when the reserve is used up the caller falls back to words.
 */
export const MEANING_MODEL = "@cf/baai/bge-small-en-v1.5";
/** Raise this when the model or the text below changes, so that jobs are read again. */
const VECTOR_VERSION = 1;

/** The account gets 10,000 free neurons a day; the rest is a safety margin. */
export const DAILY_NEURON_LIMIT = 8_000;
/** Reading postings stops here, so that searches always keep a share. */
export const INDEX_NEURON_LIMIT = 7_000;
/** https://developers.cloudflare.com/workers-ai/platform/pricing/ (1,841 per million tokens). */
const NEURONS_PER_TOKEN = 1_841 / 1_000_000;
const MAX_TOKENS = 512;
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";
const MAX_WISH_LENGTH = 400;
const SEARCH_TIMEOUT_MS = 2_000;
/** Reading all job numbers after a Worker starts takes longer than one answer of the model. */
const VECTORS_TIMEOUT_MS = 5_000;
const STUCK_LOAD_MS = 20_000;
const MATCHES = 100;
/** The closest jobs that are checked against the filters first; see nearestAllowed. */
const NEAREST = 2_000;
const VECTORS_FRESH_MS = 15 * 60_000;
/** One database answer holds this many jobs' numbers (about 3 MB). */
const VECTOR_PAGE = 5_000;

/** Row n of `values` (DIMENSIONS numbers) belongs to ids[n]. One block, because 50,000 small arrays need far more memory. */
export type JobVectors = { ids: string[]; values: Int8Array; companies?: Uint32Array; companyCount?: number };

/**
 * All job numbers, kept in the memory of one Worker (about 25 MB for 50,000 jobs),
 * so that a search does not read them from the database again. A new job is
 * found by its words at once, and by its meaning after at most 15 minutes.
 * Searches that arrive while the numbers load wait for the same load.
 */
export type VectorCache = { startedAt?: number; loaded?: boolean; load?: Promise<JobVectors>; wishes?: Map<string, Float32Array> };

export type MeaningModel = {
  run(model: string, input: { text: string[]; pooling: "cls" }): Promise<unknown>;
};

/** The binding, unless MEANING_SEARCH=off or the deploy has no model. */
export function meaningModel(env: { AI?: MeaningModel; MEANING_SEARCH?: string }) {
  return env.AI && env.MEANING_SEARCH?.trim().toLowerCase() !== "off" ? env.AI : null;
}

/** A token is at least one character. The few letters that split into more are inside the margin above. */
export function worstCaseNeurons(texts: string[]) {
  return texts.reduce((sum, text) => sum + Math.min(MAX_TOKENS, text.length + 2), 0) * NEURONS_PER_TOKEN;
}

/** Books neurons under a key: a day, or the name of a one-time test. */
export async function bookNeurons(database: D1Database, key: string, amount: number, limit: number) {
  if (!(amount >= 0) || amount > limit) return false;
  const row = await database.prepare(`INSERT INTO ai_free_usage (day, neurons) VALUES (?1, ?2)
    ON CONFLICT(day) DO UPDATE SET neurons = neurons + ?2 WHERE neurons + ?2 <= ?3 RETURNING neurons`)
    .bind(key, amount, limit).first<{ neurons: number }>();
  return Boolean(row);
}

/** Books the neurons for one call. False = the free allowance could run out, so do not call. */
export async function reserveNeurons(database: D1Database, amount: number, limit: number, now = new Date()) {
  return bookNeurons(database, now.toISOString().slice(0, 10), amount, limit);
}

const ROLE_HEADING = /what you['’]ll (?:do|be doing|own)|what you will do|responsibilities|the role\b|about the role|your role|in this role|you will:|role summary|the opportunity/i;

/** The company's field is in the opening lines, and the work is under the role heading. */
export function meaningText(job: { title: string; companyName: string; description: string | null }) {
  const text = postingPlainText(job.description || "");
  const heading = ROLE_HEADING.exec(text);
  const work = heading ? text.slice(heading.index, heading.index + 450) : text.slice(500, 950);
  return `${job.title} at ${job.companyName}. ${text.slice(0, 500)} ${work}`.trim();
}

async function loadVectors(database: D1Database): Promise<JobVectors> {
  const ids: string[] = [];
  const pages: Int8Array[] = [];
  for (let after = "";;) {
    const { results } = await database.prepare("SELECT job_id AS id, vector FROM job_vectors WHERE job_id > ? ORDER BY job_id LIMIT ?")
      .bind(after, VECTOR_PAGE).all<{ id: string; vector: string }>();
    pages.push(unpackVectors(results.map((row) => row.vector)));
    for (const row of results) ids.push(row.id);
    if (results.length < VECTOR_PAGE) break;
    after = results[results.length - 1].id;
  }
  const values = new Int8Array(ids.length * DIMENSIONS);
  let start = 0;
  for (const page of pages) {
    values.set(page, start);
    start += page.length;
  }
  return { ids, values, ...await companiesOf(database, ids) };
}

/** The company of each job as a number, so that all postings of a company can be read together. */
async function companiesOf(database: D1Database, ids: string[]) {
  // Both columns are in jobs_search_v2_idx, so this does not read the postings.
  const { results } = await database.prepare("SELECT id, company_id AS company FROM jobs WHERE status='verified_open'")
    .all<{ id: string; company: string }>();
  const companyOf = new Map(results.map((job) => [job.id, job.company]));
  const numbers = new Map<string, number>();
  const companies = Uint32Array.from(ids, (id) => {
    const company = companyOf.get(id) || id;
    if (!numbers.has(company)) numbers.set(company, numbers.size);
    return numbers.get(company)!;
  });
  return { companies, companyCount: numbers.size };
}

/**
 * A company this far above the average (in standard deviations) is clearly in
 * the field. Read by eye on 15 fields and 617 companies: most names above it
 * are right, and below it right and wrong names are mixed.
 */
const CLOSE_COMPANY = 1.7;

function averageAndSpread(values: Float32Array) {
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  return [average, Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length)];
}
const ENOUGH_COMPANIES = 30;

/**
 * How well each job's company fits a field of work. One posting can mislead (a
 * marketing job is close to "marketing" in every company), so this uses the
 * mean of all postings of the company and its three closest ones.
 */
export function companyFit(topic: Float32Array, { ids, values, companies, companyCount = 0 }: JobVectors) {
  if (!companies) return { scores: new Float32Array(ids.length), close: -Infinity };
  const scores = similarities(topic, values);
  const sums = new Float64Array(companyCount * DIMENSIONS);
  const best = new Float32Array(companyCount * 3).fill(-1);
  for (let job = 0; job < ids.length; job += 1) {
    const company = companies[job];
    for (let index = 0; index < DIMENSIONS; index += 1) sums[company * DIMENSIONS + index] += values[job * DIMENSIONS + index];
    let score = scores[job];
    for (let place = company * 3; place < company * 3 + 3; place += 1) {
      if (score > best[place]) [best[place], score] = [score, best[place]];
    }
  }
  const fit = new Float32Array(companyCount);
  const all: number[][] = Array.from({ length: companyCount }, () => []);
  for (let job = 0; job < ids.length; job += 1) all[companies[job]].push(scores[job]);
  const usual = Float32Array.from(all, (list) => list.sort((a, b) => a - b)[list.length >> 1] ?? -1);
  for (let company = 0; company < companyCount; company += 1) {
    let dot = 0;
    let square = 0;
    for (let index = 0; index < DIMENSIONS; index += 1) {
      const value = sums[company * DIMENSIONS + index];
      dot += topic[index] * value;
      square += value * value;
    }
    const top = Array.from(best.subarray(company * 3, company * 3 + 3)).filter((score) => score > -1);
    fit[company] = (square ? dot / Math.sqrt(square) : 0) + top.reduce((sum, score) => sum + score, 0) / (top.length || 1);
  }
  const [average, spread] = averageAndSpread(fit);
  // A company with many clients or products has three close postings in nearly
  // every field. Its usual posting shows that it does not work in this one, so
  // the lower one of the two numbers counts.
  const [usualAverage, usualSpread] = averageAndSpread(usual);
  if (usualSpread) for (let company = 0; company < companyCount; company += 1) {
    fit[company] = Math.min(fit[company], average + spread * (usual[company] - usualAverage) / usualSpread);
  }
  return {
    scores: Float32Array.from(companies, (company) => fit[company]),
    close: companyCount < ENOUGH_COMPANIES ? -Infinity : average + CLOSE_COMPANY * spread,
  };
}

function readVectors(database: D1Database, cache: VectorCache) {
  // A load that never ended (its request was stopped) must not block later searches.
  const age = Date.now() - (cache.startedAt || 0);
  if (cache.load && age < (cache.loaded ? VECTORS_FRESH_MS : STUCK_LOAD_MS)) return cache.load;
  const load = loadVectors(database);
  Object.assign(cache, { load, loaded: false, startedAt: Date.now() });
  load.then(() => { if (cache.load === load) cache.loaded = true; }, () => { if (cache.load === load) cache.load = undefined; });
  return load;
}

const orderOf = (scores: Float32Array) => Uint32Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]);

/**
 * The closest jobs that pass the filters. Most searches need only the first
 * check. When few of the closest jobs pass (a rare place, for example), the
 * filters leave a short list, so that list is read and ranked instead.
 */
export async function nearestAllowed(database: D1Database, plan: SearchPlan, scores: Float32Array, vectors: JobVectors) {
  const order = orderOf(scores);
  const nearest = Array.from(order.subarray(0, NEAREST));
  const { results } = await database.prepare(`${plan.idsSql} AND +jobs.id IN (SELECT value FROM json_each(?))`)
    .bind(...plan.bindings, JSON.stringify(nearest.map((job) => vectors.ids[job]))).all<{ id: string }>();
  const passed = new Set(results.map((job) => job.id));
  // A company that could take all the places alone is spread out; no other one is.
  const several = (jobs: number[]) =>
    spreadCompanies([jobs], (job) => vectors.companies?.[job] ?? job, MATCHES, MATCHES).slice(0, MATCHES).map((job) => vectors.ids[job]);
  if (passed.size >= MATCHES || order.length <= NEAREST) return several(nearest.filter((job) => passed.has(vectors.ids[job])));
  const all = new Set((await database.prepare(plan.idsSql).bind(...plan.bindings).all<{ id: string }>()).results.map((job) => job.id));
  const matches: number[] = [];
  for (const job of order) {
    if (all.has(vectors.ids[job])) matches.push(job);
    if (matches.length === NEAREST) break;
  }
  return several(matches);
}

async function embed(model: MeaningModel, texts: string[]) {
  const answer = await model.run(MEANING_MODEL, { text: texts, pooling: "cls" }) as { data?: number[][] };
  if (answer?.data?.length !== texts.length || answer.data.some((vector) => vector.length !== DIMENSIONS)) {
    throw new Error("The model returned an unexpected answer.");
  }
  return answer.data;
}

const SOURCE_KEY = `'${VECTOR_VERSION}:' || LENGTH(COALESCE(jobs.description, '')) || ':' || jobs.title`;

/** Job text changes are looked for among the events of this many days. */
const CHANGED_WITHIN_DAYS = 3;

/**
 * Reads open jobs that have no numbers yet, or whose text changed, newest first.
 * Finds them from small indexes; only the jobs it will read are opened in full.
 */
export async function indexJobVectors(database: D1Database, model: MeaningModel, limit: number) {
  const changedSince = new Date(Date.now() - CHANGED_WITHIN_DAYS * 86_400_000).toISOString();
  const page = await database.prepare(`SELECT jobs.id, jobs.title, jobs.description, companies.name AS companyName,
      ${SOURCE_KEY} AS sourceKey
    FROM (
      SELECT id FROM (SELECT jobs.id FROM jobs LEFT JOIN job_vectors ON job_vectors.job_id=jobs.id
        WHERE jobs.status='verified_open' AND job_vectors.job_id IS NULL
        ORDER BY jobs.published_at DESC, jobs.id LIMIT ?1)
      UNION SELECT entity_id FROM changes WHERE change_type='job_updated' AND occurred_at >= ?2
      UNION SELECT job_id FROM job_vectors WHERE source_key NOT LIKE '${VECTOR_VERSION}:%'
    ) AS due
    CROSS JOIN jobs ON jobs.id=due.id JOIN companies ON companies.id=jobs.company_id
    LEFT JOIN job_vectors ON job_vectors.job_id=jobs.id
    WHERE jobs.status='verified_open' AND (job_vectors.job_id IS NULL OR job_vectors.source_key <> ${SOURCE_KEY})
    ORDER BY jobs.published_at DESC, jobs.id LIMIT ?1`).bind(limit, changedSince)
    .all<{ id: string; title: string; description: string | null; companyName: string; sourceKey: string }>();
  let indexed = 0;
  let stopped: "free_allowance_reserved" | null = null;
  for (let start = 0; start < page.results.length; start += 50) {
    const jobs = page.results.slice(start, start + 50);
    const texts = jobs.map(meaningText);
    if (!await reserveNeurons(database, worstCaseNeurons(texts), INDEX_NEURON_LIMIT)) {
      stopped = "free_allowance_reserved";
      break;
    }
    const vectors = await embed(model, texts);
    // One statement for the group: Cloudflare counts statements per request.
    await database.prepare(`INSERT INTO job_vectors (job_id, source_key, vector)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?) WHERE 1
      ON CONFLICT(job_id) DO UPDATE SET source_key=excluded.source_key, vector=excluded.vector`)
      .bind(JSON.stringify(jobs.map((job, index) => [job.id, job.sourceKey, packVector(vectors[index])]))).run();
    indexed += jobs.length;
  }
  await database.prepare(`DELETE FROM job_vectors WHERE job_id IN (
    SELECT job_vectors.job_id FROM job_vectors LEFT JOIN jobs ON jobs.id=job_vectors.job_id
    WHERE jobs.id IS NULL OR jobs.status <> 'verified_open' LIMIT 500)`).run();
  const left = await database.prepare(`SELECT COUNT(*) AS total FROM jobs
    LEFT JOIN job_vectors ON job_vectors.job_id=jobs.id
    WHERE jobs.status='verified_open' AND job_vectors.job_id IS NULL`).first<{ total: number }>();
  return { indexed, not_indexed_yet: Number(left?.total || 0), stopped };
}

export type SearchPlan = { dataSql: string; idsSql: string; bindings: unknown[] };
export type MatchedBy = "words" | "meaning" | "words and meaning";

/** Mixes two rankings: a job that is high in either one comes first. */
export function mixRankings(words: string[], meaning: string[]) {
  const score = new Map<string, number>();
  for (const list of [words, meaning]) {
    list.forEach((id, rank) => score.set(id, (score.get(id) || 0) + 1 / (60 + rank)));
  }
  const inWords = new Set(words);
  const inMeaning = new Set(meaning);
  return [...score].sort((a, b) => b[1] - a[1]).map(([id]) => ({
    id,
    matchedBy: (inWords.has(id) ? inMeaning.has(id) ? "words and meaning" : "words" : "meaning") as MatchedBy,
  }));
}

const RECENT_WISHES = 200;

/** The numbers of short texts, or null when the free allowance or the time is used up. */
async function embedWishes(database: D1Database, model: MeaningModel, cache: VectorCache, texts: string[]) {
  // People change one word at a time, and page 2 asks again, so recent answers are kept.
  const recentWishes = cache.wishes ||= new Map();
  const wanted = texts.map((text) => QUERY_PREFIX + text.slice(0, MAX_WISH_LENGTH));
  const missing = [...new Set(wanted)].filter((text) => !recentWishes.has(text));
  if (missing.length) {
    if (!await reserveNeurons(database, worstCaseNeurons(missing), DAILY_NEURON_LIMIT)) return null;
    const vectors = await embed(model, missing);
    missing.forEach((text, index) => recentWishes.set(text, Float32Array.from(vectors[index])));
  }
  const found = wanted.map((text) => recentWishes.get(text)!);
  for (const text of [...recentWishes.keys()].slice(0, Math.max(0, recentWishes.size - RECENT_WISHES))) recentWishes.delete(text);
  return found;
}

/** Reads wishes and the job numbers together. Null = the search must go on with words alone. */
export async function readMeaning(database: D1Database, model: MeaningModel | null, cache: VectorCache, texts: string[]) {
  if (!model || !texts.length) return null;
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const within = <T>(work: Promise<T>, milliseconds: number) => Promise.race([
    work, new Promise<null>((resolve) => { timers.push(setTimeout(() => resolve(null), milliseconds)); }),
  ]);
  try {
    const [wishes, vectors] = await Promise.all([
      within(embedWishes(database, model, cache, texts), SEARCH_TIMEOUT_MS),
      within(readVectors(database, cache), VECTORS_TIMEOUT_MS),
    ]);
    return wishes && vectors?.ids.length ? { wishes, vectors } : null;
  } catch (error) {
    console.error("Search by meaning failed; using words.", error instanceof Error ? error.message : error);
    return null;
  } finally {
    timers.forEach(clearTimeout);
  }
}
