import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { decideStage, readStage, homepageProfile, moneyLabel, parseSearchResults, rankEvidence, raiseEvidence, raisesToAdd, stageName, stageTargets, textNamesCompany, textStatesAmount, textStatesRound, validateCompanyFunding, type StageCompany, type StageEvidence } from "../lib/radar/funding-stage";
import { stageWithYear } from "../lib/stage-label";
import { persistCompanyFunding } from "../lib/funding-store";
import { BOOTSTRAPPED, isBootstrapped } from "../lib/bootstrapped";
import { memoryLlmCache } from "../lib/radar/llm";
import { memorySpendLedger } from "../lib/radar/spend";

const now = new Date("2026-12-22T00:00:00Z");
const company: StageCompany = { id: "company_acme", name: "Acme", domain: "acme.ai", description: "Robots", industry: "Robotics", stage: "Not published", latestFundingDate: null };
const item = (text: string, url = "https://techcrunch.com/a", date: string | null = "2026-01-10"): StageEvidence => ({ title: "", text, url, date });
const reading = (rounds: Array<{ round: string | null; amountUsd: number | null; date: string | null; source: number }>, extra = {}) => ({ matching: [0, 1, 2], rounds, accelerator: null, status: "private", ...extra });

test("funding stage: round names and what a text states", () => {
  assert.equal(stageName("Series B1 extension"), "Series B");
  assert.equal(stageName("pre seed"), "Pre-seed");
  assert.equal(stageName("strategic"), null);
  assert.equal(textStatesRound("a pre-seed round", "Seed"), false);
  assert.equal(textStatesRound("its Series A round", "Series B"), false);
  assert.equal(textStatesAmount("raised $12.5 million", 12_500_000), true);
  assert.equal(textStatesAmount("raised $12.5 million", 15_000_000), false);
  assert.equal(textNamesCompany("Acmeology raises", company), false);
  assert.equal(textNamesCompany("Acme raises", company), true);
});

test("funding stage: money labels use the same limits as the raises page", () => {
  assert.equal(moneyLabel(999_999), "$1M");
});

test("funding stage: the latest stated round wins, unstated claims are dropped", () => {
  const evidence = [item("Acme raises $5M seed round"), item("Acme raises $20M Series A led by X", "https://techcrunch.com/b"), item("Acme raised money", "https://techcrunch.com/c")];
  const { record } = decideStage(company, evidence, reading([
    { round: "Seed", amountUsd: 5e6, date: "2024-02", source: 0 },
    { round: "Series A", amountUsd: 20e6, date: "2025-06-03", source: 1 },
    { round: "Series B", amountUsd: 50e6, date: "2026-02-01", source: 2 },
  ]), now);
  assert.deepEqual([record?.stage, record?.label, record?.announcedOn, record?.sourceUrl], ["Series A", "$20M Series A", "2025-06-03", "https://techcrunch.com/b"]);
});

test("funding stage: a newer unlabelled raise keeps the last stated stage", () => {
  const evidence = [item("Acme raises $20M Series A"), item("Acme raises $90M", "https://techcrunch.com/b")];
  const { record } = decideStage(company, evidence, reading([
    { round: "Series A", amountUsd: 20e6, date: "2025-06-03", source: 0 }, { round: null, amountUsd: 90e6, date: "2026-10-05", source: 1 },
  ]), now);
  assert.deepEqual([record?.stage, record?.label, record?.announcedOn], ["Series A", "$90M funding round", "2026-10-05"]);
});

test("funding stage: Form D evidence never states a round; other companies are ignored", () => {
  const filing = raiseEvidence({ companyName: "Acme Inc.", companyDomain: "acme.ai", roundType: "series_a", roundInferred: 1, amountUsd: 13e6, announcedOn: "2026-12-17", sourceUrl: "https://sec.gov/x", sourceKind: "form_d" });
  const fromFiling = decideStage(company, [filing], reading([{ round: "Series A", amountUsd: 13e6, date: "2026-12-17", source: 0 }]), now);
  assert.equal(fromFiling.record?.stage, null);
  assert.equal(fromFiling.record?.label, "$13M funding round");
  assert.equal(decideStage(company, [item("Acme raises $5M seed")], reading([{ round: "Seed", amountUsd: 5e6, date: "2024-02", source: 0 }], { matching: [] }), now).record, null);
});

test("funding stage: year-only dates are not shown as a day; Y Combinator is the fallback", () => {
  const { record } = decideStage(company, [item("Acme raised a $5M seed in 2024", "https://acme.ai/a", null)], reading([{ round: "Seed", amountUsd: 5e6, date: "2024", source: 0 }]), now);
  assert.equal(record?.announcedOn, null);
  const yc = decideStage(company, [item("Acme (YC W25) builds robots", "https://www.ycombinator.com/companies/acme")], reading([], { accelerator: { name: "Y Combinator", batch: "W25", source: 0 } }), now);
  assert.deepEqual([yc.record?.stage, yc.record?.label], ["Accelerator", "Y Combinator W25"]);
});

test("funding stage: who gets looked up", () => {
  const known = { ...company, id: "k", domain: "k.ai", name: "Kay", stage: "Seed", latestFundingDate: "2026-10-01" };
  assert.deepEqual(stageTargets([company, known], [], {}, now).map((row) => row.id), ["company_acme"]);
  assert.deepEqual(stageTargets([company, known], [], { company_acme: "2026-12-20" }, now), []);
  const raise = { companyName: "Kay", companyDomain: "k.ai", roundType: "series_a", roundInferred: 0, amountUsd: 1e7, announcedOn: "2026-12-21", sourceUrl: "https://x.test", sourceKind: "news" };
  assert.deepEqual(stageTargets([known], [raise], { k: "2026-12-20" }, now).map((row) => row.id), ["k"]);
  // A new raise goes before an old gap, so a small daily limit reaches it first.
  assert.deepEqual(stageTargets([company, known], [raise], { k: "2026-12-20" }, now).map((row) => row.id), ["k", "company_acme"]);
});

test("funding stage: storing never replaces a newer round", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE companies (id TEXT PRIMARY KEY, stage TEXT, latest_funding_label TEXT, latest_funding_date TEXT, funding_mode TEXT);
    CREATE TABLE changes (id TEXT PRIMARY KEY, entity_type TEXT, entity_id TEXT, change_type TEXT, title TEXT, description TEXT, occurred_at TEXT, source_url TEXT);
    INSERT INTO companies VALUES ('a','Not published','Not published',NULL,''),('b','Series D','$150M Series D','2025-07-23','');`);
  const db = {
    prepare: (sql: string) => ({ bind: (...values: Array<string | number | null>) => ({ run: () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) }) }),
    batch: async (statements: Array<{ run(): unknown }>) => statements.map((statement) => statement.run()),
  } as unknown as D1Database;
  const base = { amountUsd: null, sourceUrl: "https://x.test/a", title: "t" };
  assert.equal(await persistCompanyFunding(db, [
    { ...base, companyId: "a", stage: "Seed", label: "$5M Seed", announcedOn: "2025-01-01" },
    { ...base, companyId: "b", stage: "Series C", label: "$1M Series C", announcedOn: "2024-01-01" },
  ]), 1);
  assert.equal(await persistCompanyFunding(db, [{ ...base, companyId: "a", stage: "Accelerator", label: "Y Combinator", announcedOn: null }]), 0);
  assert.deepEqual(sqlite.prepare("SELECT stage FROM companies ORDER BY id").all().map((row) => row.stage), ["Seed", "Series D"]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM changes").get()?.n, 1);
  assert.equal(validateCompanyFunding({ ...base, companyId: "a", stage: "Series Z", label: "x", announcedOn: null }), "stage");
});

test("bootstrapped: the live fix marks only the listed companies without a known raise, and a raise ends it", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE companies (id TEXT PRIMARY KEY, domain TEXT, stage TEXT, latest_funding_label TEXT, latest_funding_date TEXT, funding_mode TEXT)");
  const add = sqlite.prepare("INSERT INTO companies VALUES (?1, ?1, ?2, '', ?3, 'Not published')");
  for (const [domain] of BOOTSTRAPPED) add.run(domain, "Not published", null);
  add.run("unknown.example", "Not published", null);
  const { readFile } = await import("node:fs/promises");
  const fix = await readFile("scripts/sql/once/2026-12-30-bootstrapped.sql", "utf8");
  sqlite.exec("UPDATE companies SET stage='Series A', latest_funding_date='2026-01-01' WHERE domain='close.com'");
  sqlite.exec(fix);
  const marked = sqlite.prepare("SELECT domain FROM companies WHERE stage='Bootstrapped' AND funding_mode='Bootstrapped' ORDER BY domain").all().map((row) => row.domain);
  assert.deepEqual(marked, BOOTSTRAPPED.map(([domain]) => domain).filter((domain) => domain !== "close.com").sort());
  assert.ok(isBootstrapped("Ahrefs.com") && !isBootstrapped("unknown.example"));
  const db = {
    prepare: (sql: string) => ({ bind: (...values: Array<string | number | null>) => ({ run: () => ({ meta: { changes: /^UPDATE/.test(sql) ? Number(sqlite.prepare(sql).run(...values).changes) : 0 } }) }) }),
    batch: async (statements: Array<{ run(): unknown }>) => statements.map((statement) => statement.run()),
  } as unknown as D1Database;
  await persistCompanyFunding(db, [{ companyId: "ahrefs.com", stage: null, label: "$9M funding round", announcedOn: "2027-01-05", amountUsd: 9e6, sourceUrl: "https://x.test", title: "t" }]);
  assert.equal(sqlite.prepare("SELECT stage FROM companies WHERE id='ahrefs.com'").get()?.stage, "Not published");
});

test("funding stage: homepage text says what the company does", () => {
  assert.equal(homepageProfile(`<title>Acme &amp; Co</title><meta content="Robots that don't fall" name="description"><meta property="og:description" content="Robots that don't fall">`), "Acme & Co. Robots that don't fall");
  assert.equal(homepageProfile("<p>nothing</p>"), "");
});

test("funding stage: one startup database is not enough, two sources or a news story are", () => {
  const claim = [{ round: "Series C", amountUsd: null, date: "2025-09", source: 0 }];
  const weak = item("Acme Series C", "https://wellrun.test/acme");
  assert.equal(decideStage(company, [weak], reading(claim), now).record, null);
  assert.equal(decideStage(company, [weak, item("Acme closed its Series C", "https://other.test/x")], reading(claim), now).record?.stage, "Series C");
  assert.equal(decideStage(company, [weak, item("Acme closed its Series C", "https://acme.ai/blog")], reading(claim), now).record?.sourceUrl, "https://acme.ai/blog");
});

test("funding stage: a seed round older than six years is not shown", () => {
  assert.equal(decideStage(company, [item("Acme raised seed")], reading([{ round: "Seed", amountUsd: null, date: "2013-04", source: 0 }]), now).record, null);
});

test("funding stage: the Y Combinator cheque is not a round", () => {
  const evidence = [item("Acme (YC S26) raised $500K pre-seed", "https://acme.ai/x")];
  const { record } = decideStage(company, evidence, reading([{ round: "Pre-seed", amountUsd: 500_000, date: "2026-09-01", source: 0 }], { accelerator: { name: "Y Combinator", batch: "S26", source: 0 } }), now);
  assert.deepEqual([record?.stage, record?.label], ["Accelerator", "Y Combinator S26"]);
});

test("funding stage: search rows parse, repeats go, results about the company come first", () => {
  const rows = parseSearchResults({ results: [{ title: "Other", url: "https://a.test", snippet: "x" }, { title: "Acme raises <b>seed</b>", url: "https://b.test", snippet: "acme.ai", date: "2 days ago" }, { title: "no link" }] }, now);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].date?.slice(0, 10), "2026-12-20");
  assert.equal(rankEvidence([...rows, ...rows], company).map((row) => row.url).join(), "https://b.test,https://a.test");
});

test("funding stage: a refused claim gets one more reading with the objection", async () => {
  const evidence = [item("Acme raises $5M seed"), item("Acme closes Series B", "https://techcrunch.com/b")];
  const replies = [
    { matching: [0, 1], rounds: [{ round: "Seed", amount_usd: 5e6, date: "2024-02", source: 0 }], accelerator: null, status: "private" },
    { ok: false, problem: "later Series B exists" },
    { matching: [0, 1], rounds: [{ round: "Series B", amount_usd: null, date: "2026-02", source: 1 }], accelerator: null, status: "private" },
    { ok: true, problem: null },
  ];
  const sent: string[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => { sent.push(String(init.body)); return Response.json({ choices: [{ message: { content: JSON.stringify(replies[sent.length - 1]) } }] }); }) as unknown as typeof fetch;
  const config = { baseUrl: "https://llm.test", apiKey: "k", models: { fast: "m", smart: "m" }, backups: [], monthlyBudgetUsd: 3, priceInPerM: 0, priceOutPerM: 0, userAgent: "t", reasoningEffort: "none" as const, reasoningTokenBudget: 0 };
  const outcome = await readStage(company, evidence, { config, cache: memoryLlmCache(), ledger: memorySpendLedger(), fetcher }, now);
  assert.equal(outcome.record?.stage, "Series B");
  assert.equal(sent.length, 4);
  assert.match(sent[2], /later Series B exists/);
});

test("funding stage: a small SEC filing does not hide a big labelled round", () => {
  const evidence = [item("Acme raises $130M Series C"), item("Acme raised $20M, round not stated", "https://www.sec.gov/x")];
  const { record } = decideStage(company, evidence, reading([{ round: "Series C", amountUsd: 130e6, date: "2026-01-13", source: 0 }, { round: null, amountUsd: 20e6, date: "2026-12-01", source: 1 }]), now);
  assert.equal(record?.label, "$130M Series C");
});

test("stage label: year of the same round only", () => {
  const label = (stage: string, latestFundingLabel: string, latestFundingDate: string | null) => stageWithYear({ stage, latestFundingLabel, latestFundingDate });
  assert.equal(label("Series B", "$58M Series B", "2021-07-20"), "Series B, 2021");
  assert.equal(label("Series B", "$58M Series B", null), "Series B");
  assert.equal(label("Series F", "$150M funding round", "2026-10-02"), "Series F");
  assert.equal(label("Accelerator", "Y Combinator W24", null), "Y Combinator W24");
  assert.equal(label("Not published", "Not published", null), "");
});

test("funding stage: rounds only the company page has go to the raises list once", () => {
  const found = (companyName: string, companyDomain: string, title: string, announcedOn: string) => ({ companyName, companyDomain, title, announcedOn, sourceUrl: "https://techcrunch.com/x" });
  const held = (companyName: string, companyDomain: string | null, amountUsd: number, announcedOn: string) => ({ companyName, companyDomain, roundType: "seed", roundInferred: false, amountUsd, announcedOn, sourceUrl: "https://finsmes.com/x", sourceKind: "news" });
  const added = raisesToAdd([
    found("Ramp", "ramp.com", "Ramp announced $3B funding round", "2026-12-16"),
    found("LanceDB", "lancedb.com", "LanceDB announced $57.5M Series B Funding", "2026-12-17"),
    found("AgentPhone", "agentphone.ai", "AgentPhone announced $4.5M Seed Round", "2026-12-10"),
    found("Mural", "mural.co", "Mural announced $50M Series B", "2026-12-10"),
    found("Seed Labs", "seedlabs.com", "Seed Labs announced a partnership", "2026-12-10"),
    found("Absurd", "absurd.com", "Absurd announced $5.3M Seed", "2026-12-10"),
    found("Absurd", "absurd.com", "Absurd announced $5M Seed", "2026-12-01"),
  ], [
    held("Ramp", "ramp.com", 1.85e9, "2026-10-12"), held("LanceDB", "lancedb.com", 57.5e6, "2026-11-19"),
    held("AgentPhone", null, 4.5e6, "2026-12-10"), held("Mural", null, 5e6, "2026-12-01"),
  ]);
  assert.deepEqual(added.map((raise) => [raise.companyName, raise.roundType, raise.amountUsd, raise.companyDomain]), [
    ["Ramp", "unknown", 3e9, "ramp.com"], ["AgentPhone", "seed", 4.5e6, "agentphone.ai"], ["Absurd", "seed", 5.3e6, "absurd.com"],
  ]);
});
