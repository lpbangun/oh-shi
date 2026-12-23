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
const MAX_CANDIDATES = 20_000;
const MATCHES = 100;
const VECTORS_FRESH_MS = 15 * 60_000;

/**
 * All job numbers, kept in the memory of one Worker (about 3 MB for 7,500 jobs),
 * so that a search does not read them from the database again. A new job is
 * found by its words at once, and by its meaning after at most 15 minutes.
 */
export type VectorCache = { readAt?: number; vectors?: Map<string, Int8Array> };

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

function unpackVector(packed: string) {
  const bytes = atob(packed);
  return Int8Array.from({ length: DIMENSIONS }, (_, index) => (bytes.charCodeAt(index) << 24) >> 24);
}

async function readVectors(database: D1Database, cache: VectorCache) {
  if (cache.vectors && Date.now() - cache.readAt! < VECTORS_FRESH_MS) return cache.vectors;
  const rows = await database.prepare("SELECT job_id AS id, vector FROM job_vectors LIMIT ?")
    .bind(MAX_CANDIDATES).all<{ id: string; vector: string }>();
  cache.vectors = new Map(rows.results.map((row) => [row.id, unpackVector(row.vector)]));
  cache.readAt = Date.now();
  return cache.vectors;
}

function similarity(wish: Float32Array, vector: Int8Array) {
  let sum = 0;
  let square = 0;
  for (let index = 0; index < DIMENSIONS; index += 1) {
    const value = vector[index];
    sum += wish[index] * value;
    square += value * value;
  }
  return square ? sum / Math.sqrt(square) : 0;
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
    await database.batch(jobs.map((job, index) => database.prepare(`INSERT INTO job_vectors (job_id, source_key, vector)
      VALUES (?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET source_key=excluded.source_key, vector=excluded.vector`)
      .bind(job.id, job.sourceKey, packVector(vectors[index]))));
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

type SearchPlan = { dataSql: string; bindings: unknown[] };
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!await reserveNeurons(database, worstCaseNeurons([text]), DAILY_NEURON_LIMIT)) return null;
    const vectors = await Promise.race([
      embed(model, [text]),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SEARCH_TIMEOUT_MS); }),
    ]);
    if (!vectors) return null;
    const wish = Float32Array.from(vectors[0]);
    const [wordPlan, limitPlan] = await Promise.all([
      plan(input.words, "jobs.id, COUNT(*) OVER () AS total"),
      plan({ ...input.limits, sort: "posted" }, "jobs.id"),
    ]);
    const [words, candidates, known] = await Promise.all([
      database.prepare(wordPlan.dataSql).bind(...wordPlan.bindings, MATCHES, 0).all<{ id: string; total: number }>(),
      database.prepare(limitPlan.dataSql).bind(...limitPlan.bindings, MAX_CANDIDATES, 0).all<{ id: string }>(),
      readVectors(database, input.cache),
    ]);
    const meaning = candidates.results.flatMap(({ id }) => {
      const vector = known.get(id);
      return vector ? [{ id, score: similarity(wish, vector) }] : [];
    })
      .sort((a, b) => b.score - a.score).slice(0, MATCHES).map((job) => job.id);
    if (!meaning.length) return null;
    return { wordTotal: Number(words.results[0]?.total || 0), jobs: mixRankings(words.results.map((job) => job.id), meaning) };
  } catch (error) {
    console.error("Search by meaning failed; using words.", error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
