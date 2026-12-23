/**
 * Fits and tests the next-role forecast (lib/radar/next-roles.ts) on public data.
 *
 *   pnpm exec tsx scripts/radar/next-role-fit.ts [--write] [--at=2026-12-22] [--jobs=file.json]
 *
 * Free: it reads only the public OH SHI API. The test never uses the future: to
 * test the 30 days after a date, it fits on earlier periods and other companies.
 * --write saves the parameters for the live forecast in next-roles-params.ts, but
 * only when the new version had less error than the live one in a 30-day period
 * that neither of them learned from (newVersionWins). If not, it learns noise.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  boardFacts, countTitles, datedJobs, featureRows, FEATURES, freezeForecast, HORIZON_DAYS, MIN_CASES_TO_CHANGE, newVersionWins, NEXT_ROLES, roleProbabilities, roleSector, scoreForecasts,
  type BoardFacts, type FrozenForecast, type NextRoleJob, type NextRoleParams, type RoleSector,
} from "../../lib/radar/next-roles";
import { NEXT_ROLE_PARAMS } from "../../lib/radar/next-roles-params";

const DAY = 86_400_000;
const flag = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const origin = process.env.OH_SHI_BASE_URL || "https://ohshi.lpbangun.workers.dev";
type Row = NextRoleJob & { companyId: string; sector: string };

async function pull(status: string): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor = "";
  do {
    const url = `${origin}/api/v1/intelligence?view=jobs&status=${status}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const body = await response.json() as { data: Array<Row & { company?: { sector?: string } }>; page: { next_cursor: string | null } };
    rows.push(...body.data.map(({ id, title, publishedAt, closedAt, summary, companyId, company }) => ({ id, title, publishedAt, closedAt, summary, companyId, sector: company?.sector || "" })));
    cursor = body.page.next_cursor || "";
  } while (cursor);
  return rows;
}

/** Logistic regression with a small ridge penalty, by Newton steps. */
export function fitLogistic(rows: number[][], outcomes: number[], ridge = 1) {
  const width = rows[0].length + 1;
  let weights = new Array<number>(width).fill(0);
  for (let step = 0; step < 30; step += 1) {
    const gradient = new Array<number>(width).fill(0);
    const hessian = Array.from({ length: width }, () => new Array<number>(width).fill(0));
    rows.forEach((row, index) => {
      const x = [1, ...row];
      const p = 1 / (1 + Math.exp(-x.reduce((sum, value, at) => sum + value * weights[at], 0)));
      for (let a = 0; a < width; a += 1) {
        gradient[a] += (outcomes[index] - p) * x[a];
        for (let b = 0; b < width; b += 1) hessian[a][b] += p * (1 - p) * x[a] * x[b];
      }
    });
    for (let a = 1; a < width; a += 1) { gradient[a] -= ridge * weights[a]; hessian[a][a] += ridge; }
    const move = solve(hessian, gradient);
    weights = weights.map((value, at) => value + move[at]);
    if (Math.max(...move.map(Math.abs)) < 1e-8) break;
  }
  return { intercept: weights[0], weights: weights.slice(1) };
}

function solve(matrix: number[][], vector: number[]) {
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < rows.length; column += 1) {
    const pivot = rows.slice(column).reduce((best, row, index) => Math.abs(row[column]) > Math.abs(rows[best][column]) ? index + column : best, column);
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    for (let row = 0; row < rows.length; row += 1) {
      if (row === column) continue;
      const factor = rows[row][column] / rows[column][column];
      for (let at = column; at <= rows.length; at += 1) rows[row][at] -= factor * rows[column][at];
    }
  }
  return rows.map((row, index) => row[rows.length] / row[index]);
}

type Example = { company: string; sector: RoleSector; facts: BoardFacts; titles: Map<string, number>; happened: Set<string> };

function examplesAt(companies: Map<string, Row[]>, at: number): Example[] {
  return [...companies].flatMap(([company, jobs]) => {
    const dated = datedJobs(jobs);
    const facts = boardFacts(dated, at);
    if (!facts) return [];
    return [{ company, facts, titles: countTitles(dated.filter((job) => job.published <= at)), sector: roleSector(jobs[0].sector, jobs), happened: new Set(dated.filter((job) => job.published > at && job.published <= at + HORIZON_DAYS * DAY).map((job) => job.role)) }];
  });
}

function fit(examples: Example[], version: string): NextRoleParams {
  const overall = examples.reduce((sum, item) => sum + item.happened.size, 0) / (examples.length * NEXT_ROLES.length);
  const base = Object.fromEntries(NEXT_ROLES.map((role) =>
    [role, (examples.filter((item) => item.happened.has(role)).length + 10 * overall) / (examples.length + 10)]));
  const share = (items: Example[], parent?: Record<string, number>) => {
    const counts = NEXT_ROLES.map((role) => items.reduce((sum, item) => sum + (item.titles.get(role) || 0), 0) + (parent ? 100 * parent[role] : 0.5));
    const all = counts.reduce((sum, value) => sum + value, 0);
    return Object.fromEntries(NEXT_ROLES.map((role, index) => [role, counts[index] / all]));
  };
  const everywhere = share(examples);
  const sectorLift = Object.fromEntries((["ai_dev", "fintech", "health_bio", "other"] as const).map((sector) => {
    const here = share(examples.filter((item) => item.sector === sector), everywhere);
    return [sector, Object.fromEntries(NEXT_ROLES.map((role) => [role, Math.log(here[role] / everywhere[role])]))];
  }));
  const rows = examples.flatMap((item) => featureRows(item.facts, item.sector, { base, sectorLift }));
  const outcomes = examples.flatMap((item) => NEXT_ROLES.map((role) => item.happened.has(role) ? 1 : 0));
  return { version, base, sectorLift, ...fitLogistic(rows, outcomes) };
}

/** For each company that posted a job: error of the live version minus error of the new one. */
function gainsOver(live: NextRoleParams, next: NextRoleParams, examples: Example[]) {
  const error = (item: Example, params: NextRoleParams) => roleProbabilities(item.facts, item.sector, params)
    .reduce((sum, { role, probability }) => sum + (probability - (item.happened.has(role) ? 1 : 0)) ** 2, 0);
  return examples.filter((item) => item.happened.size).map((item) => error(item, live) - error(item, next));
}

const foundIn = (params: NextRoleParams, examples: Example[]) => examples.reduce((sum, item) =>
  sum + roleProbabilities(item.facts, item.sector, params).slice(0, 3).filter(({ role }) => item.happened.has(role)).length, 0);

const foldOf = (company: string) => [...company].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7) % 10;

async function main() {
  const file = flag("jobs");
  const rows: Row[] = file ? JSON.parse(readFileSync(file, "utf8")) : (await Promise.all(["verified_open", "verified_closed"].map(pull))).flat();
  const at = flag("at") ? Date.parse(`${flag("at")}T00:00:00Z`) : Date.now();
  const companies = new Map<string, Row[]>();
  for (const row of rows) companies.set(row.companyId, [...(companies.get(row.companyId) || []), row]);
  const cutoffs = [3, 2, 1].map((months) => at - months * HORIZON_DAYS * DAY);
  const samples = cutoffs.map((cutoff) => examplesAt(companies, cutoff));

  // Test: each cutoff is forecast by models that saw only earlier periods and other companies.
  const frozen: FrozenForecast[] = [];
  for (const test of [1, 2]) {
    for (let fold = 0; fold < 10; fold += 1) {
      const params = fit(samples.slice(0, test).flat().filter((item) => foldOf(item.company) !== fold), "test");
      for (const item of samples[test]) {
        if (foldOf(item.company) !== fold) continue;
        const jobs = companies.get(item.company)!;
        frozen.push(freezeForecast(item.company, jobs, jobs[0].sector, new Date(cutoffs[test]), params)!);
      }
    }
  }
  const score = scoreForecasts(frozen, companies, new Date(at));
  const share = (value: number) => `${Math.round((value / score.posted) * 1000) / 10}%`;
  console.log(JSON.stringify({
    postings: rows.length, forecasts: score.companies, posted_something: score.posted,
    first_correct: share(score.firstCorrect), top3_correct: share(score.top3Correct),
    common_top3_correct: share(score.commonTop3Correct),
    roles_found: [score.namedCorrect, score.commonNamedCorrect, score.postedRoles].join(" / common ").replace(/ common (?=\d+$)/, " posted "),
    early_roles_found: { ours: score.namedEarlyCorrect, common: score.commonEarlyNamedCorrect, posted: score.postedEarlyRoles }, early_signal: { cases: score.earlySignalCases, correct: score.earlySignalCorrect, common_guess_correct: score.commonEarlyCorrect },
    brier_skill: Number(score.brierSkill?.toFixed(3)),
    bands: score.bands.map((band) => `${band.from}-${Math.min(1, band.to)}: n=${band.forecasts} said ${band.said.toFixed(3)} happened ${band.happened.toFixed(3)}`),
  }, null, 2));

  const day = new Date(at).toISOString().slice(0, 10);
  const params = fit(samples.flat(), `next-roles-${day}`);
  console.log(Object.fromEntries(FEATURES.map((name, index) => [name, Number(params.weights[index].toFixed(2))])));

  // The test period starts after the live version was made, and the tested version learned only from earlier periods.
  const liveSince = Date.parse(`${NEXT_ROLE_PARAMS.version.slice(-10)}T00:00:00Z`);
  const sameRoles = NEXT_ROLES.length === Object.keys(NEXT_ROLE_PARAMS.base).length && NEXT_ROLES.every((role) => role in NEXT_ROLE_PARAMS.base);
  if (!sameRoles) console.log("The list of roles changed, so there is no live version to compare with.");
  const candidate = fit(samples.slice(0, 2).flat(), "candidate");
  const extraFound = sameRoles ? foundIn(candidate, samples[2]) - foundIn(NEXT_ROLE_PARAMS, samples[2]) : 0;
  const verdict = newVersionWins(sameRoles ? gainsOver(NEXT_ROLE_PARAMS, candidate, samples[2]) : [], extraFound);
  const fresh = cutoffs[2] >= liveSince;
  console.log(`new version against ${NEXT_ROLE_PARAMS.version}: gain ${verdict.gain.toFixed(4)} (95% range ${verdict.low.toFixed(4)} to ${verdict.high.toFixed(4)}), ${extraFound} more posted types found, ` +
    `${samples[2].filter((item) => item.happened.size).length} companies, at least ${MIN_CASES_TO_CHANGE} needed; test period ${fresh ? "is new for both" : `is not over: run it ${HORIZON_DAYS} days after the live version was made`}`);
  if (!process.argv.includes("--write")) return;
  if (sameRoles && (!fresh || !verdict.wins)) { console.log("Not saved: the new version did not prove that it is better."); return; }
  const round = (value: number) => Number(value.toFixed(4));
  writeFileSync(new URL("../../lib/radar/next-roles-params.ts", import.meta.url), `// Written by scripts/radar/next-role-fit.ts. Do not edit by hand.
import type { NextRoleParams } from "./next-roles";

export const NEXT_ROLE_PARAMS: NextRoleParams = {
  version: ${JSON.stringify(params.version)},
  intercept: ${round(params.intercept)},
  // ${FEATURES.join(", ")}
  weights: [${params.weights.map(round).join(", ")}],
  // Share of companies that posted the role in a 30-day period.
  base: {
${NEXT_ROLES.map((role) => `    ${JSON.stringify(role)}: ${round(params.base[role])},`).join("\n")}
  },
  sectorLift: {
${Object.entries(params.sectorLift).map(([sector, lift]) => `    ${sector}: { ${NEXT_ROLES.map((role) => `${JSON.stringify(role)}: ${round(lift![role])}`).join(", ")} },`).join("\n")}
  },
};
`);
}

if (process.argv[1]?.endsWith("next-role-fit.ts")) await main();
