import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { normalizeAshby, normalizeLever } from "../lib/ats-adapters";
import { buildJobSearchSql, parseJobSearch } from "../lib/job-search";
import { backfillPayRanges } from "../lib/pay-backfill";
import { formatPayRange, parsePayRange, resolveCompensation } from "../lib/pay-range";
import { boardContentChanged } from "../lib/refresh-schedule";

const read = (text: string) => {
  const pay = parsePayRange(text);
  return pay ? formatPayRange(pay) : null;
};

test("pay is read in the shapes real postings use", () => {
  const cases: Array<[string, string]> = [
    ["COMPENSATION $260,000 - $350,000 USD DEPENDING ON YOUR LOCATION", "$260K–$350K"],
    ["What We Offer - $170-210K base salary and meaningful equity", "$170K–$210K"],
    ["base salary for this role is currently $100,000 - 150,000. Pay Grades", "$100K–$150K"],
    ["This position has a salary range of $159,000, to $230,000. Benefits", "$159K–$230K"],
    ["Target Salary Range: $139,254-$168,318 Mattermost takes a market-based approach", "$139K–$168K"],
    ["estimated annual base salary$85,000–$100,000, with a bonus", "$85K–$100K"],
    ["annual base salary for this role is currently $1 61 ,000 - $ 230 ,000.", "$161K–$230K"],
    ["base hourly rate for this role is currently $38-$41. Pay Grades", "$38–$41/hr"],
    ["Technician II Pay Range: $31.50 - $38.50 Location", "$31.50–$38.50/hr"],
    ["This is a contract role paying $70 to $90 per hour", "$70–$90/hr"],
    ["The monthly rate for this internship is $12,500 USD + housing stipend", "$12.5K/mo"],
    ["COMPENSATION CAD $196,800 – $295,200 We are", "CA$197K–CA$295K"],
    ["COMPENSATION $180,000 OTE 50/50 Split", "$180K OTE"],
    ["COMPENSATION - $80,000–$300,000 TC (base + equity)", "$80K–$300K total"],
    ["Compensation IT Helpdesk I: $29-$39/hour IT Helpdesk II: $36-$45/hour", "$29–$45/hr"],
  ];
  for (const [text, expected] of cases) assert.equal(read(text), expected, text);
});

test("escaped Greenhouse HTML is read, and base pay wins over OTE", () => {
  const range = (low: string, high: string) =>
    `&lt;div class=&quot;pay-range&quot;&gt;&lt;span&gt;${low}&lt;/span&gt;&lt;span class=&quot;divider&quot;&gt;&amp;mdash;&lt;/span&gt;&lt;span&gt;${high} USD&lt;/span&gt;&lt;/div&gt;`;
  assert.equal(read(`Pay Range ${range("$185,067", "$231,333.50")} OTE (On Target Earning) ${range("$370,134", "$462,667")}`), "$185K–$231K");
  assert.equal(read(`base salary (this does not include bonus, equity and benefits): ${range("$24", "$27")}`), "$24–$27/hr");
});

test("money that is not this job's pay is never shown", () => {
  for (const text of [
    "We automate how over $275B in annualized spend. Fertility HRA (up to $10,000 per year)",
    "In 2026, we raised a $400 million Series D at a $5.4 billion valuation",
    "Managed $50K-$250K/month in spend and scaled budgets",
    "Close deals of $100,000 - $500,000 ACV with enterprise buyers",
    "projected to earn an annualized total compensation averaging ~$600k based on H1 results",
    "$5,000 relocation bonus for eligible employees",
    "$100 per month Lifestyle Stipend", "",
  ]) assert.equal(read(text), null, text);
  assert.equal(resolveCompensation("", "No pay here."), "See posting");
  assert.equal(resolveCompensation("$130K - $175K + 0.05% equity", ""), "$130K - $175K + 0.05% equity");
  assert.equal(resolveCompensation("USD 160000–200000 per year", ""), "$160K–$200K");
  assert.equal(resolveCompensation("$200K", "The expected salary range is $200K OTE. - Base and commission split 50/50"), "$200K OTE");
  assert.equal(resolveCompensation("$200K–$250K", "Compensation: $120,000 - $150,000 OTE"), "$200K–$250K");
});

test("Ashby and Lever pay fields are used", () => {
  const ashby = normalizeAshby({ jobs: [{
    id: "a", title: "Engineer", location: "New York", jobUrl: "https://jobs.ashbyhq.com/acme/a",
    descriptionPlain: "Build.",
    compensation: {
      compensationTierSummary: "$81K – $87K • 0.5% – 1.75% • Offers Bonus",
      summaryComponents: [
        { compensationType: "EquityPercentage", interval: "NONE", minValue: 0.5, maxValue: 1.75 },
        { compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 81000, maxValue: 87000 },
      ],
    },
  }] });
  assert.equal(ashby[0].compensation, "$81K–$87K");
  const lever = normalizeLever([{
    id: "l", text: "Technician", hostedUrl: "https://jobs.lever.co/acme/l",
    categories: { location: "Boston" }, descriptionPlain: "Fix things.",
    salaryRange: { currency: "USD", interval: "per-hour-wage", min: 30, max: 42 },
  }]);
  assert.equal(lever[0].compensation, "$30–$42/hr");
});

test("a new reader version alone is not an employer change", () => {
  assert.equal(boardContentChanged("v1:aa:1", "v2:bb:1"), false);
  assert.equal(boardContentChanged("v2:aa:1", "v2:bb:1"), true);
  assert.equal(boardContentChanged(null, "v2:bb:1"), false);
});

test("D1: backfill fills only unknown pay, and pay sorts by value", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "pay-range" },
  });
  t.after(() => miniflare.dispose());
  const database = await miniflare.getD1Database("DB") as unknown as D1Database;
  await database.prepare("CREATE TABLE jobs (id TEXT PRIMARY KEY, compensation TEXT NOT NULL, description TEXT)").run();
  const rows: Array<[string, string, string]> = [
    ["a", "See posting", "Salary: $90,000 - $120,000"], ["b", "See posting", "No pay."],
    ["c", "$50K - $100K + 1.00% equity", "Salary: $1,000,000"], ["d", "$100–$110/hr", ""],
    ["e", "CA$120K–CA$140K", ""], ["f", "$180K–$250K", ""],
    ["g", "$900 once, about 8 a month", ""],
  ];
  await database.batch(rows.map((row) => database.prepare("INSERT INTO jobs VALUES (?, ?, ?)").bind(...row)));
  const first = await backfillPayRanges(database, "", 1);
  assert.deepEqual(first, { read: 1, filled: 1, next_after: "a" });
  assert.deepEqual(await backfillPayRanges(database, "a", 10), { read: 1, filled: 0, next_after: null });

  const order = async (sort: string) => {
    const { dataSql: sql } = buildJobSearchSql(parseJobSearch(new URLSearchParams({ sort })), "jobs.id");
    const clause = sql.slice(sql.lastIndexOf("ORDER BY"), sql.lastIndexOf("LIMIT"));
    return (await database.prepare(`SELECT id FROM jobs ${clause}`).all<{ id: string }>())
      .results.map((row) => row.id).join("");
  };
  assert.equal(await order("comp_high"), "fdaecbg");
  assert.equal(await order("comp_low"), "ceafdbg");
});
