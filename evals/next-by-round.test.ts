import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Miniflare } from "miniflare";
import { likelyRoles, whyLine } from "../lib/likely-roles";
import type { RaiseRecord } from "../lib/radar/raises";
import { persistRaises, persistTrackers } from "../lib/radar/store";
import { forecastNextRoles, type NextRoleJob, type NextRolesForecast } from "../lib/radar/next-roles";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript," + encodeURIComponent(
          "export const env = {}; export const exports = {}; export function waitUntil() {}",
        ),
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const workers = await import("cloudflare:workers");
const { NEXT_ROUNDS, readNextByRound } = await import("../lib/home/next-by-round");
hooks.deregister();

const now = new Date("2026-12-22T12:00:00Z");
let jobId = 0;
const ashby = (title: string, publishedAt: string): NextRoleJob =>
  ({ id: `job_ashby_test_${++jobId}`, title, publishedAt, closedAt: null });
const forecast = (jobs: NextRoleJob[], at = now) => forecastNextRoles(jobs, "", at);

test("whyLine gives the real input of the first likely role as a short phrase", () => {
  const recent = forecast([
    ashby("Account Executive", "2026-12-01T00:00:00Z"),
    ashby("Senior Account Executive", "2026-11-20T00:00:00Z"),
    ashby("Account Manager", "2026-11-02T00:00:00Z"),
    ashby("Software Engineer", "2026-02-01T00:00:00Z"),
  ]);
  assert.equal(recent.roles[0].role, "Sales");
  assert.equal(whyLine(recent), "3 new sales jobs in the last 90 days");

  const open = forecast([ashby("Account Executive", "2026-06-01T00:00:00Z")]);
  assert.equal(open.roles[0].role, "Sales");
  assert.equal(whyLine(open), "1 older sales job still open");

  const none = forecast([ashby("Recruiter", "2026-12-01T00:00:00Z")]);
  assert.equal(none.roles[0].role, "Software engineering");
  assert.equal(whyLine(none), "no software engineering job open now; startups often post this type");

  assert.equal(whyLine(null), null);
  const low = forecast([ashby("Customer Success Manager", "2026-06-01T00:00:00Z")]);
  assert.ok(low.roles.every((role) => role.probability < 0.075));
  assert.equal(whyLine(low), null);
  assert.equal(whyLine({ ...recent, roles: recent.roles.map((role) => ({ ...role, reason: "" })) }), null);
  assert.equal(whyLine({ ...recent, roles: recent.roles.map((role) => ({ ...role, reason: "It posted other words." })) }), null);
});

const raise = (id: string, name: string, domain: string, roundType: RaiseRecord["roundType"], announcedOn: string, over: Partial<RaiseRecord> = {}): RaiseRecord => ({
  id, companyName: name, companyDomain: domain, roundType, roundInferred: false, amountUsd: null,
  announcedOn, sourceKind: "news", sourceUrl: `https://news.example/${id}`, evidenceUrl: `https://news.example/${id}`,
  investors: [], industry: null, region: null, country: "US", confidence: 70, ...over,
});

const company = (db: D1Database, id: string, name: string, domain: string, slug: string, sector: string) =>
  db.prepare(`INSERT INTO companies (
    id, slug, name, domain, description, founded_year, headquarters, employee_range,
    industry, sector, stage, funding_mode, lifecycle_status, hiring_score, evidence_confidence,
    latest_funding_label, latest_funding_date, careers_url, source_url, open_job_count, last_verified_at
  ) VALUES (?, ?, ?, ?, '', NULL, '', '', '', ?, '', '', '', 0, 0, '', NULL, '', '', 0, '')`)
    .bind(id, slug, name, domain, sector);

test("next roles by round: grouping, newest three, without, scope and forecasts only", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "next-by-round" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  (workers.env as unknown as { DB?: D1Database }).DB = db;
  assert.equal(await readNextByRound(db, now), null);

  await db.batch([
    company(db, "pre", "Pre Co", "pre.example", "pre-co", "Financial Technology"),
    company(db, "beta", "Seed Beta", "beta.example", "seed-beta", "Other"),
    company(db, "alpha", "Seed Alpha", "alpha.example", "seed-alpha", "Not published"),
    company(db, "delta", "Seed Delta", "delta.example", "seed-delta", "Healthcare"),
    company(db, "nofc", "Seed No Forecast", "nofc.example", "seed-no-forecast", ""),
    company(db, "common", "Seed Common", "common.example", "seed-common", "Unknown"),
    company(db, "foreign", "Foreign Co", "foreign.example", "foreign-co", "Consumer"),
    company(db, "dco", "D Co", "dco.example", "d-co", "Consumer"),
    company(db, "gco", "Growth Co", "gco.example", "growth-co", "Other"),
  ]);

  const good = forecast([ashby("Account Executive", "2026-12-01T00:00:00Z")]);
  const expired = forecast([ashby("Account Executive", "2026-10-01T00:00:00Z")], new Date("2026-10-23T12:00:00Z"));
  assert.equal(likelyRoles(expired, { roundType: "seed", roundInferred: false, announcedOn: "2026-12-19" }, now)?.kind, "common");

  await persistRaises(db, [
    raise("r-pre", "Pre Co", "pre.example", "pre_seed", "2026-12-15", { amountUsd: 5_000_000, country: null }),
    raise("r-beta", "Seed Beta", "beta.example", "seed", "2026-12-15", { amountUsd: 10_000_000, roundInferred: true }),
    raise("r-alpha", "Seed Alpha", "alpha.example", "seed", "2026-12-10", { amountUsd: 5_000_000, country: "CA" }),
    raise("r-delta", "Seed Delta", "delta.example", "seed", "2026-12-05", { amountUsd: 100_000_000 }),
    raise("r-nofc", "Seed No Forecast", "nofc.example", "seed", "2026-12-20", { amountUsd: 2_000_000 }),
    raise("r-common", "Seed Common", "common.example", "seed", "2026-12-19", { amountUsd: 3_000_000 }),
    raise("r-foreign", "Foreign Co", "foreign.example", "seed", "2026-12-21", { amountUsd: 99_000_000, country: "other" }),
    raise("r-dco", "D Co", "dco.example", "series_d_plus", "2026-12-14", { amountUsd: 50_000_000 }),
    raise("r-gco", "Growth Co", "gco.example", "growth", "2026-12-12", { amountUsd: 20_000_000 }),
  ], "2026-12-22T00:00:00Z");

  const tracker = (domain: string, name: string, roles: NextRolesForecast) => ({
    companyDomain: domain, companyName: name, modelVersion: "test", expected: { status: "hiring" }, roles, ghost: { score: null },
  });
  await persistTrackers(db, [
    tracker("pre.example", "Pre Co", good), tracker("beta.example", "Seed Beta", good),
    tracker("alpha.example", "Seed Alpha", good), tracker("delta.example", "Seed Delta", good),
    tracker("foreign.example", "Foreign Co", good), tracker("dco.example", "D Co", good),
    tracker("gco.example", "Growth Co", good), tracker("common.example", "Seed Common", expired),
  ], "2026-12-22T00:00:00Z");

  const result = await readNextByRound(db, now);
  assert.ok(result);
  assert.equal(result.days, 30);
  assert.deepEqual(result.rounds.map(({ key, label, short }) => [key, label, short]), [
    ["seed", "Seed", "Seed"], ["series_a", "Series A", "A"], ["series_b", "Series B", "B"],
    ["series_c", "Series C", "C"], ["series_d_plus", "D or later", "D+"],
  ]);
  assert.deepEqual(NEXT_ROUNDS.map((group) => group.rounds), [
    ["pre_seed", "seed"], ["series_a"], ["series_b"], ["series_c"], ["series_d_plus", "growth", "ipo"],
  ]);

  const seed = result.rounds.find((round) => round.key === "seed")!;
  assert.deepEqual(seed.companies.map((item) => item.name), ["Seed Beta", "Pre Co", "Seed Alpha"]);
  assert.equal(seed.without, 2, "no forecast and an expired forecast count here, not foreign or older guesses");
  assert.ok(!seed.companies.some((item) => /No Forecast|Common|Foreign|Delta/.test(item.name)));
  const pre = seed.companies.find((item) => item.name === "Pre Co")!;
  assert.deepEqual(
    { roundLabel: pre.roundLabel, roundInferred: pre.roundInferred, amountUsd: pre.amountUsd, announcedOn: pre.announcedOn, slug: pre.slug, sector: pre.sector, why: pre.why },
    { roundLabel: "Pre-seed", roundInferred: false, amountUsd: 5_000_000, announcedOn: "2026-12-15", slug: "pre-co", sector: "Financial Technology", why: whyLine(good) },
  );
  assert.equal(pre.roles[0].role, "Sales");
  assert.equal(seed.companies.find((item) => item.name === "Seed Beta")!.roundInferred, true);
  assert.equal(seed.companies.find((item) => item.name === "Seed Beta")!.sector, null);
  assert.equal(seed.companies.find((item) => item.name === "Seed Alpha")!.sector, null);

  const late = result.rounds.find((round) => round.key === "series_d_plus")!;
  assert.deepEqual(late.companies.map((item) => [item.name, item.roundLabel]), [["D Co", "Series D+"], ["Growth Co", "Growth"]]);
  assert.equal(late.companies[1].sector, null);
  assert.equal(late.without, 0);
  for (const key of ["series_a", "series_b", "series_c"]) {
    const index = result.rounds.findIndex((item) => item.key === key);
    assert.deepEqual([result.rounds[index].companies, result.rounds[index].without], [[], 0]);
  }

  await db.batch([db.prepare("DELETE FROM raises"), db.prepare("DELETE FROM tracker_snapshots")]);
  await persistRaises(db, [raise("r-plain", "Seed No Forecast", "nofc.example", "seed", "2026-12-20")], "2026-12-22T00:00:00Z");
  assert.equal(await readNextByRound(db, now), null, "a common result is not a guess");
  assert.equal(await readNextByRound({ prepare: () => { throw new Error("offline"); } } as unknown as D1Database, now), null);
});
