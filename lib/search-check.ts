import { canDecide, decide, DECISION_MODEL, worstCaseUsd, type Question } from "./decision-model";
import { PAY_UNKNOWN } from "./pay-range";
import { postingStart } from "./posting-start";
import { llmConfigFromEnv } from "./radar/llm";
import { monthKey, paidStepsOff, totalCapFromEnv } from "./radar/spend";
import { ensureRadarSchema } from "./radar/store";
import type { Job } from "./types";

/**
 * The rules of the search cannot check every wish in a sentence ("early stage",
 * "for a former nurse"). A decision model compares each found job with the
 * sentence and names the jobs that do not fit. It never adds a job.
 *
 * Test of 2026-12-26 on 40 sentences: with the check, 79% of the first ten
 * jobs were right; without it, 33%. It also hid 1 in 10 right jobs, so the page
 * lets the reader show them again.
 */
export const SEARCH_CHECK_STEP = "search-check";
/** Approved by the owner on 2026-12-26. Do not raise it without a new approval. */
export const MONTH_LIMIT_USD = 0.5;
/** One busy day, or one bad robot, must not use the money of the month. */
export const DAY_LIMIT_USD = 0.05;
export const MAX_CHECKED_JOBS = 40;
const FITS = 0.5;
const TIMEOUT_MS = 4_000;
const KEPT_ANSWERS = 200;

const wish = (job: string): Question => ({
  type: "noul",
  instructions: `Does ${job} meet every wish in the person's sentence? True only if the kind of work, the place, the level for this person, the kind of company and the type of contract fit, for each of these that the sentence asks for. False if the job breaks one of the wishes.`,
});

const known = (value: string | null | undefined) =>
  (value && value !== PAY_UNKNOWN && !/unknown|^not |see posting|^other$/i.test(value) ? value : undefined);

/** Only facts that we have: an unknown stage or field is left out, so that the model does not read it as "no". */
export function jobFacts(job: Job) {
  return {
    title: job.title, company: job.company?.name, company_field: known(job.company?.sector), company_stage: known(job.company?.stage),
    place: job.location, remote: known(job.remoteStatus), contract: known(job.employmentType), pay: known(job.compensation),
    years_asked: job.minYearsExperience ?? undefined, posting_starts: postingStart(job.description, 400) || undefined,
  };
}

type Env = Record<string, string | undefined>;
type Limits = { month: number; day: number; llm: number; total: number };
const micro = (usd: number) => Math.ceil(usd * 1_000_000);

/** Books the worst case in the shared spend ledger, in one statement, so that searches at the same time cannot pass a limit together. */
export async function bookCheck(database: D1Database, usd: number, limits: Limits, now = new Date()) {
  await ensureRadarSchema(database);
  const row = await database.prepare(`INSERT INTO spend_ledger (run_key, month, kind, provider, usd_micro, units, recorded_at)
    SELECT ?1, ?2, 'llm', ?3, ?4, 1, ?5 FROM (
      SELECT COALESCE(SUM(usd_micro), 0) AS total,
        COALESCE(SUM(CASE WHEN kind='llm' THEN usd_micro END), 0) AS llm,
        COALESCE(SUM(CASE WHEN run_key LIKE '${SEARCH_CHECK_STEP}:%' THEN usd_micro END), 0) AS month,
        COALESCE(SUM(CASE WHEN run_key=?1 THEN usd_micro END), 0) AS day
      FROM spend_ledger WHERE month=?2)
    WHERE total + ?4 <= ?6 AND llm + ?4 <= ?7 AND month + ?4 <= ?8 AND day + ?4 <= ?9
    ON CONFLICT(run_key, kind, provider) DO UPDATE SET
      usd_micro = usd_micro + excluded.usd_micro, units = units + 1, recorded_at = excluded.recorded_at
    RETURNING usd_micro`)
    .bind(runKey(now), monthKey(now), DECISION_MODEL.id, micro(usd), now.toISOString(),
      micro(limits.total), micro(limits.llm), micro(limits.month), micro(limits.day)).first();
  return Boolean(row);
}

const runKey = (now: Date) => `${SEARCH_CHECK_STEP}:${now.toISOString().slice(0, 10)}`;

/** Replaces the booked worst case by the real cost. */
async function correctBooking(database: D1Database, booked: number, real: number, now: Date) {
  await database.prepare("UPDATE spend_ledger SET usd_micro = MAX(0, usd_micro - ?1 + ?2) WHERE run_key=?3 AND kind='llm' AND provider=?4")
    .bind(micro(booked), micro(real), runKey(now), DECISION_MODEL.id).run();
}

/** One visitor gets this many checks a day, so that one robot cannot use the checks of everybody. */
export const VISITOR_CHECKS = 30;
const MANY_VISITORS = 5_000;
const visits = { day: "", counts: new Map<string, number>() };

/**
 * Counts in the memory of one Worker only, so no address is stored, and a new
 * Worker starts at zero. The limits of the money are the ones in bookCheck.
 */
export function visitorMayCheck(address: string, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (visits.day !== day || visits.counts.size > MANY_VISITORS) Object.assign(visits, { day, counts: new Map() });
  const count = (visits.counts.get(address) || 0) + 1;
  visits.counts.set(address, count);
  return count <= VISITOR_CHECKS;
}

const answered = new Map<string, string[]>();

/**
 * The ids of the jobs that do not fit the sentence. Null means "not checked"
 * (no key, switched off, a limit reached, or no answer): show the search as it is.
 */
export async function findMisfits(
  { database, env, fetcher }: { database: D1Database; env: Env; fetcher?: typeof fetch },
  sentence: string, found: Job[], now = new Date()
): Promise<string[] | null> {
  const config = llmConfigFromEnv(env, now);
  const jobs = found.slice(0, MAX_CHECKED_JOBS);
  if (!canDecide(config) || paidStepsOff(env).has(SEARCH_CHECK_STEP) || !jobs.length) return null;
  const memory = JSON.stringify([sentence, ...jobs.map(({ id }) => id)]);
  const before = answered.get(memory);
  if (before) return before;

  const name = (index: number) => `job_${index + 1}`;
  const state = { person_wants: sentence, jobs: Object.fromEntries(jobs.map((job, index) => [name(index), jobFacts(job)])) };
  const questions = Object.fromEntries(jobs.map((_, index) => [name(index), wish(name(index))]));
  const worst = worstCaseUsd(state, questions);
  const limits = { month: MONTH_LIMIT_USD, day: DAY_LIMIT_USD, llm: config.monthlyBudgetUsd, total: totalCapFromEnv(env) };
  if (!await bookCheck(database, worst, limits, now)) return null;
  const { answers, usd } = await decide(config, state, questions, { timeoutMs: TIMEOUT_MS, fetcher });
  // With an unknown cost, the full booking stays.
  if (usd !== null) await correctBooking(database, worst, usd, now);
  if (!answers) return null;

  // A job without an answer stays: unknown is not "no".
  const misfits = jobs.flatMap(({ id }, index) => ((answers[name(index)]?.yes ?? 1) < FITS ? [id] : []));
  if (answered.size >= KEPT_ANSWERS) answered.delete(answered.keys().next().value!);
  answered.set(memory, misfits);
  return misfits;
}
