import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { commonRolesFit, likelyRoles } from "../lib/likely-roles";
import { QUIET_RAISE } from "../lib/quiet-raise";
import { WRONG_GUESS } from "../lib/raise-jobs";
import type { NextRolesForecast } from "../lib/radar/next-roles";

const SEC = "https://www.sec.gov/Archives/edgar/data/1/primary_doc.xml";

test("a raise is quiet only when a filing is all we have and the company has open jobs", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "quiet-raise" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, domain TEXT, latest_funding_label TEXT, latest_funding_date TEXT)"),
    db.prepare("CREATE TABLE jobs (id TEXT, company_id TEXT, title TEXT, status TEXT, posting_kind TEXT)"),
    db.prepare("CREATE TABLE raises (id TEXT, company_domain TEXT, company_key TEXT, name_key TEXT, amount_usd INTEGER, announced_on TEXT, source_kind TEXT, evidence_json TEXT)"),
  ]);
  const add = async (id: string, { kind = "form_d", evidence = [SEC], amount = 5_000_000 as number | null, on = "2026-12-01", jobs = true, label = "Not published", funded = null as string | null, name = id } = {}) => {
    const domain = `${id}.example`;
    await db.batch([
      db.prepare("INSERT INTO raises VALUES (?,?,?,?,?,?,?,?)").bind(id, domain, domain, name, amount, on, kind, JSON.stringify(evidence)),
      db.prepare("INSERT INTO companies VALUES (?,?,?,?)").bind(id, domain, label, funded),
      ...(jobs ? [db.prepare("INSERT INTO jobs VALUES (?,?,'Engineer','verified_open','role')").bind(`job-${id}`, id)] : []),
    ]);
  };
  await add("quiet");
  await add("homepage", { evidence: [SEC, "https://www.homepage.example/"] });
  await add("noamount", { amount: null });
  await add("copied", { label: "$5M funding round", funded: "2026-12-01" });
  await add("oldround", { label: "$9M Series A", funded: "2025-01-01" });
  await add("story", { evidence: [SEC, "https://news.example/2026/story-raises-5m"] });
  await add("ownblog", { evidence: [SEC, "https://ownblog.example/blog/we-raised"] });
  await add("news", { kind: "news", evidence: ["https://news.example/2026/other"] });
  await add("nojobs", { jobs: false });
  await add("large", { amount: 600_000_000 });
  await add("named", { label: "$6M Seed", funded: "2026-11-01" });
  await add("twice", { name: "twice" });
  await add("twice-news", { kind: "news", name: "twice", on: "2026-10-20" });
  const { results } = await db.prepare(`SELECT r.id FROM raises r WHERE ${QUIET_RAISE} ORDER BY r.id`).all<{ id: string }>();
  assert.deepEqual(results.map((row) => row.id), ["copied", "homepage", "noamount", "oldround", "quiet"]);
});

test("the common roles show only where they fit", () => {
  const fits = (industry: string | null, ...titles: string[]) => commonRolesFit(["Sales", "Software engineering"], { industry, jobs: { newest: titles.map((title) => ({ title })) } });
  assert.equal(fits("Other", "After Care Program Educator", "Karate Teacher"), false);
  assert.equal(fits("Other", "Karate Teacher", "Account Executive"), true);
  assert.equal(fits("Biotechnology"), false);
  assert.equal(fits("Other Technology"), true);
  assert.equal(fits(null), true);
});

test("a guessed round is not shown when we know the stage of the company", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "wrong-guess" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE companies (domain TEXT, stage TEXT)"),
    db.prepare("CREATE TABLE raises (id TEXT, company_domain TEXT, round_inferred INTEGER)"),
    db.prepare("INSERT INTO companies VALUES ('late.example','Series D'),('new.example','Not published')"),
    db.prepare("INSERT INTO raises VALUES ('late','late.example',1),('stated','late.example',0),('new','new.example',1),('nosite',NULL,1)"),
  ]);
  const { results } = await db.prepare(`SELECT r.id FROM raises r WHERE ${WRONG_GUESS}`).all<{ id: string }>();
  assert.deepEqual(results.map((row) => row.id), ["late"]);
});

test("a percentage is only for a forecast of the company itself", () => {
  const now = new Date("2026-12-30T00:00:00Z");
  const raise = { roundType: "seed", roundInferred: true, announcedOn: "2026-12-20" };
  const item = (role: string, probability: number, listed_now: boolean) => ({ role, probability, percent: `about ${probability * 100}%`, listed_now, times_typical: 1, compared_with_typical: "", reason: "" });
  const forecast: NextRolesForecast = {
    method: "m", status: "forecast", period: { from: "2026-12-29", to: "2027-01-28" }, early_signal: null, note: "",
    roles: [item("Sales", 0.3, true), item("Marketing", 0.1, false), item("Operations", 0.04, false)],
  };
  assert.deepEqual(likelyRoles(forecast, raise, now), { kind: "forecast", until: "2027-01-28", roles: [
    { role: "Sales", percent: "about 30%", listedNow: true }, { role: "Marketing", percent: "about 10%", listedNow: false },
  ] });
  const common = likelyRoles(null, raise, now);
  assert.equal(common?.kind, "common");
  assert.equal(common?.roles.length, 3);
  assert.doesNotMatch(JSON.stringify(common), /%/);
  // An old forecast is not shown as a new one.
  assert.equal(likelyRoles(forecast, raise, new Date("2027-02-10T00:00:00Z"))?.kind, "common");
  assert.equal(likelyRoles(null, { ...raise, roundType: "unknown" }, now), null);
});
