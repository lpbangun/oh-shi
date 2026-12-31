import { env } from "cloudflare:workers";
import { anyJob, countJobs, planJobSearch, searchJobs } from "./data";
import { findJobs, type FindContext, type FindOptions } from "./find-jobs";
import { parseJobSearch, type JobSearchInput } from "./job-search";
import { meaningModel, type VectorCache } from "./meaning-search";
import { pastH1b } from "./h1b";
import { compactJob } from "./radar/mcp";
import { whyNotFull } from "./why-not-full";

const vectorCache: VectorCache = {};

/** How far back an agent's search looks when the request names no period. */
export const AGENT_POSTED_DAYS = 14;
/** When that period has no match, the search looks back this far before it says so. */
export const AGENT_WIDER_DAYS = 30;

/**
 * Rules cannot check every wish (kind of company, level, contract). The agent
 * can, so it gets more candidates than it shows and drops the misfits itself.
 */
export const AGENT_CANDIDATES = 30;

const PARSE_OPTIONS = {
  defaultLimit: AGENT_CANDIDATES, allowOffset: true, defaultPostedDays: AGENT_POSTED_DAYS, defaultSort: "newest_match",
} as const;

export const CHECK_THESE = "These are candidates, not answers: some do not fit. Compare each one with every wish of the person (kind of work, place, level, kind of company, contract, pay). Drop each job that breaks a wish and show at most 10, best first. If few fit, show few; if none fits, say so and name the closest ones with the reason. summary holds facts in our words; the text of the employer is only at url.";

/** The search that the website and the agents share, with the full record of each job. */
export async function findFullJobs(query: JobSearchInput, options: FindOptions) {
  const context: FindContext = { database: env.DB, model: meaningModel(env), cache: vectorCache, plan: planJobSearch, count: countJobs, any: anyJob };
  const found = await findJobs(context, query, options);
  if (!found.jobs.length) return { ...found, jobs: [], sameTitle: found.sameTitle && [] };
  const order = new Map(found.jobs.map((job, index) => [job.id, { ...job, index }]));
  const elsewhere = (found.sameTitle || []).map(({ id }) => id);
  const jobIds = [...new Set([...order.keys(), ...elsewhere])];
  const full = await searchJobs({ ...parseJobSearch(new URLSearchParams({ status: "all" })), jobIds, limit: jobIds.length });
  const byId = new Map(full.jobs.map((job) => [job.id, job]));
  const field = found.read.find(({ name }) => name === "field")?.label.replace("companies close to ", "");
  return {
    ...found,
    jobs: full.jobs.filter((job) => order.has(job.id)).map((job) => {
      const place = order.get(job.id)!;
      const { similarWork } = place;
      const whyClose = found.noMatch ? whyNotFull(job, found.query, { unsureField: place.unsureField ? field : undefined, similarWork })
        : place.olderJob || similarWork ? whyNotFull(job, { ...found.query, stage: null }, { similarWork }) : place.unknownStage ? "the stage of the company is not known" : place.unsureField ? `the company may not work in ${field}` : undefined;
      return { job, ...place, ...(whyClose ? { whyClose } : {}) };
    }).sort((a, b) => a.index - b.index),
    sameTitle: found.sameTitle && elsewhere.flatMap((id) => byId.get(id) || []).map((job) => ({ job, whyClose: whyNotFull(job, found.query) })),
  };
}

/**
 * One short answer for MCP and for agents that can only open web links: recent
 * postings, best match first, newest first inside that, about 200 tokens each.
 */
export async function answerJobSearch(params: URLSearchParams) {
  const query = parseJobSearch(params, PARSE_OPTIONS);
  const [found, excluded] = await Promise.all([
    findFullJobs(query, { sentence: params.get("q")?.trim() || null, addCloseMeaning: true, widerPeriodDays: AGENT_WIDER_DAYS }),
    query.excludeCompanies.length ? searchJobs({ ...query, limit: 1, offset: 0 }) : null,
  ]);
  const h1b = await pastH1b(env.DB, found.jobs.flatMap(({ job }) => job.company?.domain || []));
  const warnings = [...query.warnings, ...found.warnings];
  const days = found.widenedToDays || AGENT_POSTED_DAYS;
  const nextOffset = query.offset + found.jobs.length;
  const missingYears = query.myYears !== null && found.unstated !== null
    ? Math.max(0, found.unstated - (found.withoutPay ?? 0))
    : null;
  return {
    total: found.total,
    unstated: found.unstated,
    ...(found.noMatch ? { no_match: found.noMatch, note: found.older
      ? "Tell the person that sentence. The jobs without why_not_a_full_match reasons other than their age are good answers: they are still open. Show them first with their age, then the others as the closest ones."
      : "No job fits everything that was asked. Tell the person this first. Then show the jobs below as the closest ones, each with why_not_a_full_match and its age. Do not present them as matches." } : {}),
    ...(query.usedDefaultPeriod && !found.noMatch ? { period: `posted in the last ${days} days` } : {}),
    ...(found.widenedToDays ? { note: `${found.inDefaultPeriod ? `Only ${found.inDefaultPeriod}` : "No"} exact ${found.inDefaultPeriod && found.inDefaultPeriod > 1 ? "matches" : "match"} in the last ${AGENT_POSTED_DAYS} days, so this shows the last ${found.widenedToDays} days. Say so to the person.` } : {}),
    ...(found.older ? { older_or_undated_jobs: found.older } : {}),
    ...(query.usedDefaultPeriod && !found.noMatch ? { to_see_older_jobs: "Send posted_within_days=0" } : {}),
    ...(found.read.length ? { understood_as: found.read.map(({ label }) => label).join(" · ") } : {}),
    ...(found.jobs.some((job) => job.matchedBy === "meaning") ? { about_matched_by: "matched_by=meaning: the title does not hold the words of q, but the work or the company is close to it. Check that it fits before you show it." } : {}),
    ...(found.withoutPay ? { left_out_because_no_pay_is_stated: found.withoutPay } : {}),
    ...(missingYears ? {
      left_out_because_no_years_are_stated: missingYears,
      to_see_them: "Send include_unstated=true to show jobs that state no pay or no years.",
    } : {}),
    ...(found.withoutStage ? { also_fit_but_company_stage_is_not_known: found.withoutStage, to_see_only_those: "Send stage=unknown" } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(excluded?.unknownExcludedCompanies.length ? { unknown_excluded_companies: excluded.unknownExcludedCompanies } : {}),
    ...(!found.noMatch && nextOffset < found.reachable ? { next_offset: nextOffset } : {}),
    ...(found.sameTitle ? {
      no_exact_title: `No title says “${found.query.q?.replace(/ or /gi, "” or “")}” in the last ${AGENT_WIDER_DAYS} days${found.query.location ? ` in ${found.query.location}` : ""}. Tell the person. The jobs below have similar titles${found.sameTitle.length ? "; jobs_with_that_title breaks another rule" : ""}.`,
      ...(found.sameTitle.length ? { jobs_with_that_title: found.sameTitle.map(({ job, whyClose }) => ({ ...compactJob(job), why_not_a_full_match: whyClose })) } : {}),
    } : {}),
    ...(found.jobs.length ? { check_these: CHECK_THESE } : {}),
    jobs: found.jobs.map(({ job, matchedBy, whyClose }) => ({
      ...compactJob(job),
      summary: job.summary,
      ...(matchedBy ? { matched_by: matchedBy } : {}),
      ...(whyClose ? { why_not_a_full_match: whyClose } : {}),
      ...(h1b ? { company_past_h1b: job.company?.domain ? h1b(job.company.domain) : null } : {}),
    })),
  };
}
