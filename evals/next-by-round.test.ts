import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Miniflare } from "miniflare";
import { hireWords, joinWords, likelyRoles, roundPhrase, raisedOn, shortTitle, whyLine } from "../lib/likely-roles";
import type { RaiseRecord } from "../lib/radar/raises";
import { listRecentRaises, persistRaises, persistTrackers } from "../lib/radar/store";
import { NEXT_ROLES, forecastNextRoles, type NextRoleJob, type NextRolesForecast } from "../lib/radar/next-roles";
import type { NextRound } from "../lib/home/next-by-round";
import { formatAmount } from "../lib/money";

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
const { COMPANIES_PER_ROUND, NEXT_ROUNDS, readNextByRound, turnOrder } = await import("../lib/home/next-by-round");
const { readRaisesBand } = await import("../lib/home/raises-band");
const { getCompanyOutlook, listRaisesView } = await import("../lib/raises-view");
hooks.deregister();

const now = new Date("2026-12-22T12:00:00Z");
let jobId = 0;
const ashby = (title: string, publishedAt: string): NextRoleJob =>
  ({ id: `job_ashby_test_${++jobId}`, title, publishedAt, closedAt: null });
const forecast = (jobs: NextRoleJob[], at = now) => forecastNextRoles(jobs, "", at);

test("shortTitle drops brackets and trailing parts, and cuts a long title at a whole word", () => {
  assert.equal(shortTitle("Senior Backend Engineer, Payments (Remote - US)"), "Senior Backend Engineer");
  assert.equal(shortTitle("Account Executive - Enterprise, East"), "Account Executive");
  assert.equal(shortTitle("Head of Design | Remote"), "Head of Design");
  assert.equal(shortTitle("Product Manager – Platform"), "Product Manager");
  assert.equal(shortTitle("SDR"), "SDR");
  assert.equal(shortTitle("SDR, Enterprise"), "SDR");
  assert.equal(shortTitle("VP, Engineering"), "VP");
  assert.equal(shortTitle("Engineer, Platform"), "Engineer, Platform");
  assert.equal(shortTitle("Senior Staff Software Engineer Platform Infrastructure"), "Senior Staff Software Engineer…");
});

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


test("hireWords gives a short word for every type, without ' and ' or a comma", () => {
  const words = hireWords([...NEXT_ROLES]);
  assert.ok(NEXT_ROLES.length >= 10);
  for (const word of words) assert.ok(!word.includes(" and ") && !word.includes(","), word);
  assert.deepEqual(
    hireWords(["People and recruiting", "Customer and solutions", "Finance and legal", "Product and design", "Hardware and manufacturing", "AI, research and data"]),
    ["recruiting", "customer teams", "finance", "product", "hardware", "AI research"],
  );
  assert.deepEqual(hireWords(["Research and Development"]), ["research"]);
});

test("hireWords, joinWords, roundPhrase, raisedOn", () => {
  assert.deepEqual(hireWords(["Software engineering", "Sales", "Marketing"]), ["software engineering", "sales", "marketing"]);
  assert.deepEqual(hireWords(["AI", "AI engineering", "AI & ML"]), ["AI", "AI engineering", "AI & ml"]);
  assert.equal(joinWords([]), "");
  assert.equal(joinWords(["a"]), "a");
  assert.equal(joinWords(["a", "b"]), "a and b");
  assert.equal(joinWords(["a", "b", "c"]), "a, b and c");
  assert.equal(roundPhrase("Series B", false), "a Series B");
  assert.equal(roundPhrase("Seed", false), "a Seed round");
  assert.equal(roundPhrase("Pre-seed", false), "a Pre-seed round");
  assert.equal(roundPhrase("IPO", false), "an IPO");
  assert.equal(roundPhrase("Growth", false), "a Growth round");
  assert.equal(roundPhrase("Series B", true), "a Series B (est.)");
  assert.equal(roundPhrase("Seed", true), "a Seed round (est.)");
  assert.equal(raisedOn("2026-12-29"), "29 Dec");
  assert.equal(raisedOn("2026-12-29T12:00:00Z"), "29 Dec");
});

test("turnOrder goes newest by round, then the next company of each round", () => {
  const item = (id: string) => ({ id }) as unknown as NextRound["companies"][number];
  const rounds = [2, 0, 1, 1, 0].map((count, index) => ({
    key: String(index), label: String(index), short: String(index), without: 0,
    companies: Array.from({ length: count }, (_, company) => item(`${index}-${company}`)),
  }));
  assert.deepEqual(turnOrder(rounds), [[0, 0], [2, 0], [3, 0], [0, 1]]);
  assert.deepEqual(turnOrder([]), []);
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

const testJob = (db: D1Database, job: {
  id: string; companyId: string; title: string; status?: string; publishedAt: string; kind?: string;
}) => db.prepare(`INSERT INTO jobs (
    id, company_id, external_id, provider, source_id, title, role_family, location,
    remote_status, employment_type, compensation, canonical_url, source, status,
    first_seen_at, last_seen_at, source_updated_at, published_at, last_verified_at,
    closed_at, raw_url, discovery_channel, evidence_url, parser_version,
    snapshot_run_id, linkedin_presence_state, linkedin_evidence_url,
    linkedin_checked_at, description, summary, posting_kind, posting_kind_version
  ) VALUES (
    ?, ?, ?, 'ashby', 'test', ?, 'Other', 'Remote', 'Remote', 'Full time', 'See posting',
    ?, 'Ashby', ?, ?, ?, ?, ?, ?, NULL, ?, 'public_ats', ?, 'test',
    'test', 'unknown', NULL, NULL, NULL, ?, ?, 3
  )`).bind(
    job.id, job.companyId, job.id, job.title,
    `https://jobs.example/${job.id}`, job.status || "verified_open",
    job.publishedAt, job.publishedAt, job.publishedAt, job.publishedAt, job.publishedAt,
    `https://jobs.example/${job.id}`, `https://jobs.example/${job.id}`,
    `Summary for ${job.title}`, job.kind || "role",
  );

test("next roles by round: grouping, newest companies, without, scope and forecasts only", async (t) => {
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

  await db.batch([
    testJob(db, { id: "job-pre-sales", companyId: "pre", title: "Account Executive", publishedAt: "2026-12-18T00:00:00Z" }),
    testJob(db, { id: "job-pre-swe", companyId: "pre", title: "Software Engineer", publishedAt: "2026-12-20T00:00:00Z" }),
    testJob(db, { id: "job-pre-swe-dup", companyId: "pre", title: "software engineer, Platform", publishedAt: "2026-12-19T00:00:00Z" }),
    testJob(db, { id: "job-pre-ea", companyId: "pre", title: "Executive Assistant", publishedAt: "2026-12-22T00:00:00Z" }),
    testJob(db, { id: "job-pre-office", companyId: "pre", title: "Office Manager", publishedAt: "2026-12-21T00:00:00Z" }),
    testJob(db, { id: "job-pre-closed", companyId: "pre", title: "Marketing Manager", status: "verified_closed", publishedAt: "2026-12-23T00:00:00Z" }),
    testJob(db, { id: "job-pre-pool", companyId: "pre", title: "Account Executive", kind: "open_application", publishedAt: "2026-12-24T00:00:00Z" }),
  ]);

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
  assert.deepEqual(seed.companies.map((item) => item.name), ["Seed Beta", "Pre Co", "Seed Alpha", "Seed Delta"]);
  assert.equal(seed.without, 2, "no forecast and an expired forecast count here, not foreign or older guesses");
  assert.ok(!seed.companies.some((item) => /No Forecast|Common|Foreign/.test(item.name)));
  const pre = seed.companies.find((item) => item.name === "Pre Co")!;
  assert.deepEqual(
    { roundLabel: pre.roundLabel, roundInferred: pre.roundInferred, amountUsd: pre.amountUsd, announcedOn: pre.announcedOn, slug: pre.slug, sector: pre.sector, why: pre.why },
    { roundLabel: "Pre-seed", roundInferred: false, amountUsd: 5_000_000, announcedOn: "2026-12-15", slug: "pre-co", sector: "Financial Technology", why: whyLine(good) },
  );
  assert.equal(COMPANIES_PER_ROUND, 5);
  assert.equal(pre.href, "/company/pre-co");
  assert.equal(pre.sentence.map((part) => part.text).join(""), "Pre Co raised $5M in a Pre-seed round on 15 Dec. It may hire across sales, software engineering and marketing.");
  assert.equal(pre.roles[0].role, "Sales");
  assert.equal(seed.companies.find((item) => item.name === "Seed Beta")!.roundInferred, true);
  assert.equal(seed.companies.find((item) => item.name === "Seed Beta")!.sector, null);
  assert.equal(seed.companies.find((item) => item.name === "Seed Alpha")!.sector, null);
  assert.deepEqual(pre.open, [
    { title: "Software Engineer", href: "/job/job-pre-swe" },
    { title: "Account Executive", href: "/job/job-pre-sales" },
    { title: "Executive Assistant", href: "/job/job-pre-ea" },
  ]);
  assert.deepEqual(seed.companies.find((item) => item.name === "Seed Beta")!.open, []);

  const late = result.rounds.find((round) => round.key === "series_d_plus")!;
  assert.deepEqual(late.companies.map((item) => [item.name, item.roundLabel]), [["D Co", "Series D+"], ["Growth Co", "Growth"]]);
  assert.equal(late.companies[1].sector, null);
  assert.equal(late.without, 0);
  for (const key of ["series_a", "series_b", "series_c"]) {
    const index = result.rounds.findIndex((item) => item.key === key);
    assert.deepEqual([result.rounds[index].companies, result.rounds[index].without], [[], 0]);
  }

  // Up to five newest companies are kept; missing slugs fall back to a raise search.
  await db.batch([
    company(db, "a-one", "A One", "a1.example", "a-one", "Software"),
  ]);
  await persistRaises(db, [
    raise("a1", "A One", "a1.example", "series_a", "2026-12-20", { amountUsd: 5_000_000 }),
    raise("a2", "A & Two", "a2.example", "series_a", "2026-12-19", { roundInferred: true }),
    raise("a3", "A Three", "a3.example", "series_a", "2026-12-18", { amountUsd: 3_000_000 }),
    raise("a4", "A Four", "a4.example", "series_a", "2026-12-17", { amountUsd: 3_000_000 }),
    raise("a5", "A Five", "a5.example", "series_a", "2026-12-16", { amountUsd: 3_000_000 }),
    raise("a6", "A Six", "a6.example", "series_a", "2026-12-15", { amountUsd: 3_000_000 }),
  ], "2026-12-22T00:00:00Z");
  const aDomains = ["a1.example", "a2.example", "a3.example", "a4.example", "a5.example", "a6.example"];
  const aNames = ["A One", "A & Two", "A Three", "A Four", "A Five", "A Six"];
  await persistTrackers(db, aDomains.map((companyDomain, index) => ({
    companyDomain, companyName: aNames[index], modelVersion: "test",
    expected: { status: "hiring" }, roles: good, ghost: { score: null },
  })), "2026-12-22T00:00:00Z");
  const five = (await readNextByRound(db, now))!.rounds.find((round) => round.key === "series_a")!;
  assert.deepEqual(five.companies.map((item) => item.name), ["A One", "A & Two", "A Three", "A Four", "A Five"]);
  const aOne = five.companies[0];
  const aTwo = five.companies[1];
  assert.equal(aOne.href, "/company/a-one");
  assert.equal(aTwo.href, "/raises?q=A%20%26%20Two");
  const words = (item: typeof aOne) => hireWords(item.roles.map((role) => role.role));
  assert.equal(
    aOne.sentence.map((part) => part.text).join(""),
    `A One raised ${formatAmount(5_000_000)} in ${roundPhrase(aOne.roundLabel, aOne.roundInferred)} on ${raisedOn(aOne.announcedOn)}. It may hire across ${joinWords(words(aOne))}.`,
  );
  assert.equal(
    aTwo.sentence.map((part) => part.text).join(""),
    `A & Two raised money in ${roundPhrase(aTwo.roundLabel, aTwo.roundInferred)} on ${raisedOn(aTwo.announcedOn)}. It may hire across ${joinWords(words(aTwo))}.`,
  );
  assert.ok(aTwo.sentence[1].dim && aTwo.sentence[1].text.includes(" raised money in a Series A (est.) on 19 Dec."));

  await db.batch([db.prepare("DELETE FROM raises"), db.prepare("DELETE FROM tracker_snapshots")]);
  await persistRaises(db, [raise("r-plain", "Seed No Forecast", "nofc.example", "seed", "2026-12-20")], "2026-12-22T00:00:00Z");
  assert.equal(await readNextByRound(db, now), null, "a common result is not a guess");

  // A raise that only a social post states is hidden and counted nowhere, until a real source proves it.
  const post = "https://www.instagram.com/p/abc/";
  const billion = raise("r-post", "Seed Alpha", "alpha.example", "seed", "2026-12-20", { amountUsd: 1_200_000_000, sourceUrl: post, evidenceUrl: post });
  await persistRaises(db, [billion], "2026-12-22T00:00:00Z");
  await persistTrackers(db, [tracker("alpha.example", "Seed Alpha", good)], "2026-12-22T00:00:00Z");
  const view = async () => (await listRaisesView(db, { days: 30, rounds: null, q: "alpha", offset: 0, now })).total;
  const api = async () => (await listRecentRaises(db, { days: 30, limit: 50, offset: 0, now })).filter((item) => item.company_domain === "alpha.example").length;
  const band = async () => (await readRaisesBand(db, now))!.fresh.totalUsd;
  assert.equal(await readNextByRound(db, now), null);
  assert.deepEqual([await view(), await api(), await band()], [0, 0, 0]);
  assert.equal((await getCompanyOutlook(db, "alpha.example")).raise, null, "the company page does not show it");
  await persistRaises(db, [{ ...billion, id: undefined, amountUsd: 12_000_000, sourceUrl: "https://news.example/alpha", evidenceUrl: "https://news.example/alpha" }], "2026-12-22T01:00:00Z");
  assert.equal((await readNextByRound(db, now))?.rounds[0].companies[0].name, "Seed Alpha");
  assert.deepEqual([await view(), await api(), await band()], [1, 1, 12_000_000], "the news story replaces the amount of the post");
  assert.equal((await getCompanyOutlook(db, "alpha.example")).raise?.amountUsd, 12_000_000);
  assert.equal(await readNextByRound({ prepare: () => { throw new Error("offline"); } } as unknown as D1Database, now), null);
});
