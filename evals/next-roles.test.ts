import assert from "node:assert/strict";
import { afterRaise } from "@/lib/radar/after-raise";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import {
  forecastNextRoles, freezeForecast, MIN_CASES_TO_CHANGE, newVersionWins, scoreByModel, NEXT_ROLES, nextRoleOf, percentLabel, ROLE_EXAMPLES, roleSector, scoreForecasts, typicalLabel,
  type NextRoleJob,
} from "../lib/radar/next-roles";
import { NEXT_ROLE_PARAMS } from "../lib/radar/next-roles-params";
import { NEXT_ROLE_SCORES_STATEMENT } from "../lib/radar/schema-sql";
import { contextNextRoleForecasts } from "../lib/radar/context";
import { latestNextRoleScores, persistNextRoleForecasts, persistNextRoleScores, readNextRoles } from "../lib/radar/store";
import { fitLogistic } from "../scripts/radar/next-role-fit";

const now = new Date("2026-12-22T00:00:00Z");
let next = 0;
const job = (title: string, publishedAt: string, closedAt: string | null = null, provider = "ashby"): NextRoleJob =>
  ({ id: `job_${provider}_${next += 1}`, title, publishedAt, closedAt });

test("job titles map to roles, and resume-collection pages are not jobs", () => {
  assert.equal(nextRoleOf("Chief of Staff to the CEO"), "Operations");
  assert.equal(nextRoleOf("Regional Account Executive, Washington"), "Sales");
  assert.equal(nextRoleOf("Implementation Manager, Sales CRM"), "Customer and solutions");
  for (const title of ["Founding SDR", "Head of Sales"]) assert.equal(nextRoleOf(title), "Sales", title);
  for (const title of ["Ops Associate", "Head of Operations"]) assert.equal(nextRoleOf(title), "Operations", title);
  assert.deepEqual(Object.keys(ROLE_EXAMPLES).sort(), [...NEXT_ROLES].sort());
  assert.equal(nextRoleOf("Founding Product Marketer"), "Marketing");
  assert.equal(nextRoleOf("Technical Recruiter, Core Engineering"), "People and recruiting");
  for (const title of ["Kivo Health Talent Community", "General Application", "Open Application"]) assert.equal(nextRoleOf(title), null, title);
  assert.deepEqual(Object.keys(NEXT_ROLE_PARAMS.base).sort(), [...NEXT_ROLES].sort());
});

test("percentages are rounded to what the test supports", () => {
  assert.equal(percentLabel(0.049), "under 5%");
  assert.equal(percentLabel(0.23), "about 25%");
  assert.equal(percentLabel(0.47), "about 45%");
  assert.equal(percentLabel(0.93), "50% or more");
  assert.equal(typicalLabel(3.1), "3 times the typical startup");
  assert.equal(typicalLabel(1), "the same as the typical startup");
});

test("a forecast has 3 ordered roles, reasons, and an early signal that is not listed", () => {
  const jobs = [
    job("Account Executive", "2026-12-01T00:00:00Z"), job("Senior Account Executive", "2026-11-20T00:00:00Z"),
    job("Account Manager", "2026-11-02T00:00:00Z"), job("Software Engineer", "2026-02-01T00:00:00Z"),
  ];
  const forecast = forecastNextRoles(jobs, "", now);
  assert.equal(forecast.status, "forecast");
  assert.deepEqual(forecast.period, { from: "2026-12-22", to: "2027-01-21" });
  assert.equal(forecast.roles.length, 3);
  assert.equal(forecast.roles[0].role, "Sales");
  assert.match(forecast.roles[0].reason, /^It posted 3 job titles of this type in the last 90 days/);
  assert.ok(forecast.roles[0].times_typical > 1);
  assert.ok(forecast.roles[0].probability >= forecast.roles[1].probability);
  assert.equal(forecast.early_signal!.listed_now, false);
  assert.equal(forecast.early_signal!.evidence, "weak");
  assert.ok(!["Sales", "Software engineering"].includes(forecast.early_signal!.role));
});

test("a small company with no job of a type gets a first-hire hint", () => {
  const small = [job("Software Engineer", "2026-12-01T00:00:00Z")];
  assert.match(forecastNextRoles(small, "", now).early_signal!.reason, /it can be the first hire of this type/);
  assert.doesNotMatch(forecastNextRoles(small, "", now).roles.find((item) => item.role === "Software engineering")!.reason, /first hire/);
  const large = Array.from({ length: 11 }, (_, index) => job(`Software Engineer ${index}`, "2026-12-01T00:00:00Z"));
  assert.doesNotMatch(forecastNextRoles(large, "", now).early_signal!.reason, /first hire/);
});

test("one job in many cities counts one time, and future or closed jobs do not count", () => {
  const cities = ["Boston", "Austin", "Denver"].map((city) => job(`Account Executive - ${city}`, "2026-12-01T00:00:00Z"));
  const one = forecastNextRoles([cities[0]], "", now);
  assert.deepEqual(forecastNextRoles(cities, "", now), one);
  assert.deepEqual(forecastNextRoles([...cities, job("Counsel", "2026-12-25T00:00:00Z")], "", now), one);
  assert.equal(forecastNextRoles([job("Counsel", "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z")], "", now).status, "not_available");
});

test("boards outside the test get no forecast", () => {
  const forecast = forecastNextRoles([job("Account Executive", "2026-12-01T00:00:00Z", null, "greenhouse")], "", now);
  assert.equal(forecast.status, "not_available");
  assert.deepEqual(forecast.roles, []);
  assert.equal(freezeForecast("x.com", [], "", now), null);
});

test("the sector comes from the stored value first, then from the job text", () => {
  const text = (summary: string) => [{ ...job("Engineer", "2026-12-01T00:00:00Z"), summary }];
  assert.equal(roleSector("Financial Technology", text("patients")), "fintech");
  assert.equal(roleSector("Other", text("&lt;p&gt;Care for patients with clinical teams")), "health_bio");
  assert.equal(roleSector("Other", text("We sell chairs")), "other");
  assert.equal(roleSector("Other", text("")), "unknown");
});

test("scores wait for the end of the period and compare with the common guess", () => {
  const before = [job("Account Executive", "2026-11-01T00:00:00Z")];
  const frozen = freezeForecast("a.com", before, "", new Date("2026-11-22T00:00:00Z"))!;
  assert.equal(frozen.roles.length, NEXT_ROLES.length);
  const after = new Map([["a.com", [...before, job("Enterprise Account Executive", "2026-12-05T00:00:00Z"), job("Counsel", "2026-12-23T00:00:00Z")]]]);
  assert.equal(scoreForecasts([frozen], after, new Date("2026-12-10T00:00:00Z")).companies, 0);
  const score = scoreForecasts([frozen], after, new Date("2026-12-24T00:00:00Z"));
  assert.equal(score.posted, 1);
  assert.equal(score.top3Correct, 1);
  assert.equal(score.earlySignalCases, 0);
  assert.equal(score.bands.reduce((sum, band) => sum + band.forecasts, 0), NEXT_ROLES.length);
});

test("early checks, unread boards, rules and misses", () => {
  const before = [job("Account Executive", "2026-11-01T00:00:00Z"), job("Senior Account Executive", "2026-11-02T00:00:00Z")];
  const start = new Date("2026-11-22T00:00:00Z");
  const frozen = freezeForecast("a.com", before, "", start)!;
  assert.equal(frozen.roles.find(([role]) => role === "Sales")![4], "recent_2");
  const jobs = new Map([["a.com", [...before, job("Enterprise Account Executive", "2026-11-25T00:00:00Z"), job("Counsel", "2026-12-15T00:00:00Z")]]]);
  const now = new Date("2026-12-24T00:00:00Z");
  const week = scoreForecasts([frozen], jobs, now, { days: 7 });
  assert.deepEqual([week.namedCorrect, week.brierSkill, week.bands.length], [1, null, 0]);
  const month = scoreForecasts([frozen], jobs, now);
  assert.equal(month.roles.find((role) => role.role === "Finance and legal")!.missed, 1);
  assert.equal(month.rules.find((rule) => rule.rule === "recent_2")!.happened, 1);
  assert.deepEqual([month.postedRoles, month.namedCorrect, month.postedEarlyRoles], [2, 1, 1]);
  const stale = scoreForecasts([frozen], jobs, now, { boardReadAt: new Map([["a.com", "2026-12-01T00:00:00Z"]]) });
  assert.deepEqual([stale.companies, stale.notRead], [0, 1], "a board that we did not read is not a miss");
  const both = scoreByModel([frozen, { ...frozen, modelVersion: "other-method" }], jobs, now);
  assert.equal(both.length, 6);
});

test("a new version needs enough cases and a gain that is not luck", () => {
  const steady = Array.from({ length: MIN_CASES_TO_CHANGE }, (_, index) => index % 3 ? 0.02 : -0.01);
  assert.equal(newVersionWins(steady).wins, true);
  assert.equal(newVersionWins(steady.slice(1)).wins, false);
  assert.equal(newVersionWins(steady.map((_, index) => index % 2 ? 0.02 : -0.02)).wins, false);
  assert.equal(newVersionWins([]).wins, false);
  assert.equal(newVersionWins(steady, -1).wins, false, "it must not miss more posted types");
});

test("the fit finds a known slope", () => {
  const rows = Array.from({ length: 400 }, (_, index) => [index % 2]);
  const outcomes = rows.map(([value], index) => (value ? index % 8 < 6 : index % 8 < 2) ? 1 : 0);
  const { intercept, weights } = fitLogistic(rows, outcomes, 0.0001);
  assert.ok(Math.abs(1 / (1 + Math.exp(-intercept)) - 0.25) < 0.01);
  assert.ok(Math.abs(1 / (1 + Math.exp(-intercept - weights[0])) - 0.75) < 0.01);
});

test("a frozen forecast cannot be changed later in the week, and old rows read as null", async (t) => {
  const migration = await readFile("drizzle/0029_next_role_scores.sql", "utf8");
  assert.ok(migration.includes(NEXT_ROLE_SCORES_STATEMENT));
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "next-roles" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  const jobs = [job("Account Executive", "2026-09-01T00:00:00Z")];
  const at = (day: string) => freezeForecast("a.com", jobs, "", new Date(`${day}T12:00:00Z`))!;
  assert.equal(await persistNextRoleForecasts(db, [at("2026-10-05")]), 1);
  assert.equal(await persistNextRoleForecasts(db, [at("2026-10-11")]), 0, "same week");
  assert.equal(await persistNextRoleForecasts(db, [at("2026-10-12")]), 1, "next week");
  assert.equal(await persistNextRoleForecasts(db, [{ ...at("2026-10-12"), modelVersion: "other-method" }]), 1, "a second method in the same week");
  const today = freezeForecast("b.com", jobs, "", new Date())!;
  const old = freezeForecast("b.com", jobs, "", new Date(Date.now() - 8 * 86_400_000))!;
  await persistNextRoleForecasts(db, [today, old]);
  assert.deepEqual((await contextNextRoleForecasts(db, 0, 10)).filter((row) => row.companyDomain === "b.com"), [old]);
  const score = scoreForecasts([old], new Map([["b.com", jobs]]), new Date(), { days: 7 });
  await persistNextRoleScores(db, [{ modelVersion: old.modelVersion, score }]);
  assert.equal(await persistNextRoleScores(db, [{ modelVersion: old.modelVersion, score }]), 1);
  assert.deepEqual((await latestNextRoleScores(db)).map((row) => row.score), [score]);
  assert.equal(readNextRoles('{"basis":"round","sampleSize":9,"roles":[{"role":"Marketing","share":0.4}]}'), null);
  assert.equal(readNextRoles(JSON.stringify(forecastNextRoles(jobs, "", new Date("2026-10-05T00:00:00Z"))))?.status, "forecast");
});

test("the usual roles after a raise need a stated round and a recent date, and use the forecast types", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const raise = { roundType: "series_a", roundInferred: false, announcedOn: "2026-12-01" };
  assert.equal(afterRaise(raise, now)?.companies, 35);
  assert.equal(afterRaise({ ...raise, roundInferred: true }, now), null);
  assert.equal(afterRaise({ ...raise, roundType: "unknown" }, now), null);
  assert.equal(afterRaise({ ...raise, announcedOn: "2026-08-01" }, now), null);
  for (const roundType of ["seed", "series_a", "series_b", "series_c"]) {
    const { companies, posted } = afterRaise({ ...raise, roundType }, now)!;
    assert.ok(posted.every(([role, count]) => NEXT_ROLES.includes(role) && count <= companies));
  }
});
