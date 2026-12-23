import type { JobSearchInput } from "./job-search";
import { postingPlainText } from "./pay-range";

/**
 * Search by meaning. A small Workers AI model turns each posting into 384
 * numbers; postings about the same work or field sit close together. It runs
 * only inside Cloudflare's free daily allowance: every call reserves its worst
 * case first, and when the reserve is used up the caller falls back to words.
 */
export const MEANING_MODEL = "@cf/baai/bge-small-en-v1.5";
const DIMENSIONS = 384;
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
type JobVectors = { ids: string[]; values: Int8Array };

/**
 * All job numbers, kept in the memory of one Worker (about 25 MB for 50,000 jobs),
 * so that a search does not read them from the database again. A new job is
 * found by its words at once, and by its meaning after at most 15 minutes.
 * Searches that arrive while the numbers load wait for the same load.
 */
export type VectorCache = { startedAt?: number; loaded?: boolean; load?: Promise<JobVectors> };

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

/** Books the neurons for one call. False = the free allowance could run out, so do not call. */
export async function reserveNeurons(database: D1Database, amount: number, limit: number, now = new Date()) {
  if (!(amount >= 0) || amount > limit) return false;
  const row = await database.prepare(`INSERT INTO ai_free_usage (day, neurons) VALUES (?1, ?2)
    ON CONFLICT(day) DO UPDATE SET neurons = neurons + ?2 WHERE neurons + ?2 <= ?3 RETURNING neurons`)
    .bind(now.toISOString().slice(0, 10), amount, limit).first<{ neurons: number }>();
  return Boolean(row);
}

const ROLE_HEADING = /what you['’]ll (?:do|be doing|own)|what you will do|responsibilities|the role\b|about the role|your role|in this role|you will:|role summary|the opportunity/i;

/** The company's field is in the opening lines, and the work is under the role heading. */
export function meaningText(job: { title: string; companyName: string; description: string | null }) {
  const text = postingPlainText(job.description || "");
  const heading = ROLE_HEADING.exec(text);
  const work = heading ? text.slice(heading.index, heading.index + 450) : text.slice(500, 950);
  return `${job.title} at ${job.companyName}. ${text.slice(0, 500)} ${work}`.trim();
}

/** One signed byte per number: 512 characters a job, with almost no loss in the ranking. */
export function packVector(vector: readonly number[]) {
  const length = Math.hypot(...vector) || 1;
  let bytes = "";
  for (const value of vector) bytes += String.fromCharCode(Math.round((value / length) * 127) & 255);
  return btoa(bytes);
}

async function loadVectors(database: D1Database): Promise<JobVectors> {
  const ids: string[] = [];
  const pages: Int8Array[] = [];
  for (let after = "";;) {
    const { results } = await database.prepare("SELECT job_id AS id, vector FROM job_vectors WHERE job_id > ? ORDER BY job_id LIMIT ?")
      .bind(after, VECTOR_PAGE).all<{ id: string; vector: string }>();
    const page = new Int8Array(results.length * DIMENSIONS);
    results.forEach((row, index) => {
      const bytes = atob(row.vector);
      for (let at = 0; at < DIMENSIONS; at += 1) page[index * DIMENSIONS + at] = bytes.charCodeAt(at);
      ids.push(row.id);
    });
    pages.push(page);
    if (results.length < VECTOR_PAGE) break;
    after = results[results.length - 1].id;
  }
  const values = new Int8Array(ids.length * DIMENSIONS);
  let start = 0;
  for (const page of pages) {
    values.set(page, start);
    start += page.length;
  }
  return { ids, values };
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

/** Job ids, closest to the wish first. */
function rankByMeaning(wish: Float32Array, { ids, values }: JobVectors) {
  const scores = new Float32Array(ids.length);
  for (let job = 0; job < ids.length; job += 1) {
    const start = job * DIMENSIONS;
    let sum = 0;
    let square = 0;
    for (let index = 0; index < DIMENSIONS; index += 1) {
      const value = values[start + index];
      sum += wish[index] * value;
      square += value * value;
    }
    scores[job] = square ? sum / Math.sqrt(square) : 0;
  }
  return Uint32Array.from(ids.keys()).sort((a, b) => scores[b] - scores[a]);
}

/**
 * The closest jobs that pass the filters. Most searches need only the first
 * check. When few of the closest jobs pass (a rare place, for example), the
 * filters leave a short list, so that list is read and ranked instead.
 */
async function nearestAllowed(database: D1Database, plan: SearchPlan, wish: Float32Array, vectors: JobVectors) {
  const order = rankByMeaning(wish, vectors);
  const nearest = Array.from(order.subarray(0, NEAREST), (job) => vectors.ids[job]);
  const { results } = await database.prepare(`${plan.idsSql} AND +jobs.id IN (SELECT value FROM json_each(?))`)
    .bind(...plan.bindings, JSON.stringify(nearest)).all<{ id: string }>();
  const passed = new Set(results.map((job) => job.id));
  if (passed.size >= MATCHES || order.length <= NEAREST) return nearest.filter((id) => passed.has(id)).slice(0, MATCHES);
  const all = new Set((await database.prepare(plan.idsSql).bind(...plan.bindings).all<{ id: string }>()).results.map((job) => job.id));
  const matches: string[] = [];
  for (const job of order) {
    if (all.has(vectors.ids[job])) matches.push(vectors.ids[job]);
    if (matches.length === MATCHES) break;
  }
  return matches;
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

type SearchPlan = { dataSql: string; idsSql: string; bindings: unknown[] };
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

/**
 * Ranks jobs by words and by meaning. `limits` holds the exact filters without
 * the wish; both lists obey them. Null = use the word search alone.
 */
export async function searchByMeaning(input: {
  database: D1Database;
  model: MeaningModel;
  wish: string;
  words: JobSearchInput;
  limits: JobSearchInput;
  plan: (query: JobSearchInput, columns: string) => Promise<SearchPlan>;
  cache: VectorCache;
}) {
  const { database, model, plan } = input;
  const text = QUERY_PREFIX + input.wish.slice(0, MAX_WISH_LENGTH);
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const within = <T>(work: Promise<T>, milliseconds: number) => Promise.race([
    work, new Promise<null>((resolve) => { timers.push(setTimeout(() => resolve(null), milliseconds)); }),
  ]);
  try {
    if (!await reserveNeurons(database, worstCaseNeurons([text]), DAILY_NEURON_LIMIT)) return null;
    const [embedded, vectors, wordPlan, limitPlan] = await Promise.all([
      within(embed(model, [text]), SEARCH_TIMEOUT_MS),
      within(readVectors(database, input.cache), VECTORS_TIMEOUT_MS),
      plan(input.words, "jobs.id, COUNT(*) OVER () AS total"),
      plan(input.limits, "jobs.id"),
    ]);
    if (!embedded || !vectors) return null;
    const [meaning, words] = await Promise.all([
      nearestAllowed(database, limitPlan, Float32Array.from(embedded[0]), vectors),
      database.prepare(wordPlan.dataSql).bind(...wordPlan.bindings, MATCHES, 0).all<{ id: string; total: number }>(),
    ]);
    if (!meaning.length) return null;
    return { wordTotal: Number(words.results[0]?.total || 0), jobs: mixRankings(words.results.map((job) => job.id), meaning) };
  } catch (error) {
    console.error("Search by meaning failed; using words.", error instanceof Error ? error.message : error);
    return null;
  } finally {
    timers.forEach(clearTimeout);
  }
}
