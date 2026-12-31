import assert from "node:assert/strict";
import test from "node:test";
import { amountFromLabel, companiesHref, countJobs, readCompaniesQuery, selectCompanies, stageOptions, type CompanyRow } from "../lib/home/companies-table";
import { lastGood } from "../lib/home/last-good";
import { postingsHref, readPostingsFilters } from "../lib/home/postings-shared";
import { buildJobSearchSql, parseJobSearch } from "../lib/job-search";
import { findPlace, placeOptions } from "../lib/places";

const row = (name: string, extra: Partial<CompanyRow> = {}): CompanyRow =>
  ({ slug: name.toLowerCase(), name, domain: `${name.toLowerCase()}.com`, sector: "Other", stage: "", amountUsd: null, raisedOn: null, open: 0, fresh: 0, ...extra });
const names = (rows: CompanyRow[], query: string) =>
  selectCompanies(rows, readCompaniesQuery(new URLSearchParams(query))).map((item) => item.name).join(" ");

test("the companies table sorts by each column and keeps unknown values last both ways", () => {
  const rows = [
    row("Acme", { open: 5, fresh: null, stage: "Series B", amountUsd: 30e6, raisedOn: "2026-01-02", sector: "Consumer" }),
    row("Birch", { open: 9, fresh: 1 }),
    row("Cedar", { open: 0, fresh: 0, stage: "Seed", amountUsd: 4e6, raisedOn: "2026-11-02", sector: "Healthcare" }),
  ];
  assert.equal(names(rows, ""), "Birch Acme Cedar");
  assert.equal(names(rows, "dir=asc"), "Cedar Acme Birch");
  assert.equal(names(rows, "sort=name"), "Acme Birch Cedar");
  assert.equal(names(rows, "sort=stage"), "Cedar Acme Birch");
  assert.equal(names(rows, "sort=stage&dir=desc"), "Acme Cedar Birch");
  assert.equal(names(rows, "sort=amount"), "Acme Cedar Birch");
  assert.equal(names(rows, "sort=raised"), "Cedar Acme Birch");
  assert.equal(names(rows, "sort=fresh"), "Birch Cedar Acme");
  assert.equal(names(rows, "sector=healthcare"), "Cedar");
  assert.equal(names(rows, "hiring=1&q=ac"), "Acme");
  assert.equal(companiesHref(readCompaniesQuery(new URLSearchParams("sort=name&dir=desc&page=2&hiring=1"))), "/companies?hiring=1&sort=name&dir=desc&page=2");
});

test("Bootstrapped comes first in the stage order", () => {
  assert.deepEqual(stageOptions(["Series A", "Seed", "Bootstrapped", "Accelerator"]), ["Bootstrapped", "Accelerator", "Seed", "Series A"]);
});

test("new jobs use the posting date, and a board with one date for most jobs gives no number", () => {
  assert.deepEqual(countJobs([{ day: "2026-12-10", n: 2 }, { day: "2026-10-01", n: 3 }, { day: null, n: 1 }], "2026-11-22"), { open: 6, fresh: 2 });
  assert.deepEqual(countJobs([{ day: "2026-12-10", n: 9 }, { day: "2026-10-01", n: 3 }], "2026-11-22"), { open: 12, fresh: null });
  assert.deepEqual(countJobs([{ day: null, n: 4 }], "2026-11-22"), { open: 4, fresh: null });
  assert.deepEqual(countJobs([], "2026-11-22"), { open: 0, fresh: 0 });
});

test("the raise amount is read from the label only when it states dollars", () => {
  assert.equal(amountFromLabel("$400M+ Series D"), 400e6);
  assert.equal(amountFromLabel("$3B funding round"), 3e9);
  assert.equal(amountFromLabel("$3.5M Seed"), 3.5e6);
  assert.equal(amountFromLabel("CA$30M Series B"), null);
  assert.equal(amountFromLabel("Seed"), null);
});

test("a listed place matches the ways that boards write it", () => {
  const matches = (place: string, location: string) => findPlace(place)!.pattern.test(location);
  for (const text of ["New York, NY (HQ)", "NYC", "USA - New York", "NY, SF or Remote (US)", "Chicago; NY"]) assert.ok(matches("nyc", text), text);
  for (const text of ["Rochester, NY", "Albany"]) assert.ok(!matches("New York", text), text);
  assert.ok(matches("SF", "NY, SF or Remote (US)"));
  assert.ok(matches("Bay Area", "Foster City, CA"));
  assert.ok(!matches("Vancouver", "Vancouver, WA"));
  assert.ok(matches("DC", "Washington, D.C."));
  assert.equal(findPlace("Lehi"), null);
  assert.deepEqual(placeOptions([{ location: "Oakland, CA", open: 2 }, { location: "San Francisco", open: 3 }]),
    [{ label: "Bay Area", open: 5 }, { label: "San Francisco", open: 3 }]);
});

test("a listed place searches the matched locations; other text is matched as written", () => {
  const place = buildJobSearchSql(parseJobSearch(new URLSearchParams("location=NYC")), "jobs.id", [], [], ["NYC", "New York, NY"]);
  assert.match(place.countSql, /jobs\.location IN \(SELECT value FROM json_each/);
  assert.ok(place.bindings.includes('["NYC","New York, NY"]'));
  const text = buildJobSearchSql(parseJobSearch(new URLSearchParams("location=Lehi")), "jobs.id");
  assert.match(text.countSql, /instr\(LOWER\(jobs\.location\)/);
});

test("the postings address keeps every filter, and reads the names of the old site", () => {
  const href = "/postings?q=design&family=Product&location=Toronto&company=ramp&sector=Consumer&country=ca&posted=7&status=closed&remote=1&pay=1&sort=comp_high";
  assert.equal(postingsHref(readPostingsFilters(new URLSearchParams(href.split("?")[1]))), href);
  const old = readPostingsFilters(new URLSearchParams("role_family=GTM&status=verified_closed&new=1&sort=signal&sector=nope"));
  assert.deepEqual([old.family, old.status, old.posted, old.sort, old.sector], ["GTM", "closed", "1", "posted", ""]);
});

test("a failed read gives the last good copy, and an error only when there is none", async () => {
  let clock = 0;
  let reads = 0;
  let broken = true;
  const read = lastGood(async () => {
    reads += 1;
    if (broken) throw new Error("D1 DB is overloaded");
    return reads;
  }, 100, () => clock);
  const quiet = console.error;
  console.error = () => {};
  try {
    await assert.rejects(read(), /overloaded/);
    broken = false;
    assert.equal(await read(), 2);
    clock = 50;
    assert.equal(await read(), 2);
    clock = 200;
    broken = true;
    assert.equal(await read(), 2);
    broken = false;
    assert.equal(await read(), 4);
  } finally {
    console.error = quiet;
  }
});
