import assert from "node:assert/strict";
import test from "node:test";
import { parseNaturalLanguageJobSearch } from "../lib/natural-language-job-search";
import { SECTOR_TAXONOMY } from "../lib/types";

const NOW = new Date("2026-12-23T22:00:00.000Z");
const NAMES = SECTOR_TAXONOMY.filter((name) => name !== "Other");
const CASES = [(name: string) => name.toLowerCase(), (name: string) => name, (name: string) => name.toUpperCase()];

function read(sentence: string) {
  return parseNaturalLanguageJobSearch(sentence, NOW);
}

test("every company field is read in both sentence forms, in any letter case", () => {
  for (const name of NAMES) {
    for (const form of CASES) {
      const written = form(name);
      const sales = read(`sales jobs in ${written}`);
      assert.equal(sales.topic, written);
      assert.equal(sales.filters.role_family, "GTM");
      assert.equal(sales.filters.location, null);
      assert.equal(sales.filters.country, null);
      assert.equal(sales.filters.q, null);

      const jobs = read(`${written} jobs`);
      assert.equal(jobs.filters.location, null);
      assert.equal(jobs.filters.country, null);
      assert.equal(jobs.filters.q, null);
      if (name === "Human Resources") {
        assert.equal(jobs.topic, null);
        assert.equal(jobs.filters.role_family, "People operations");
      } else {
        assert.equal(jobs.topic, written);
      }
    }
  }
});

test("company fields joined with and work in place of &", () => {
  for (const name of NAMES.filter((item) => item.includes("&"))) {
    for (const form of CASES) {
      const written = form(name.replace(/\s*&\s*/g, " and "));
      const sales = read(`sales jobs in ${written}`);
      assert.equal(sales.topic, written);
      assert.equal(sales.filters.role_family, "GTM");
      assert.equal(sales.filters.location, null);
      assert.equal(sales.filters.country, null);
      assert.equal(sales.filters.q, null);

      const jobs = read(`${written} jobs`);
      assert.equal(jobs.topic, written);
      assert.equal(jobs.filters.location, null);
      assert.equal(jobs.filters.country, null);
      assert.equal(jobs.filters.q, null);
    }
  }
});

test("short company field names stay title words unless the sentence names jobs", () => {
  for (const sentence of ["consumer product manager", "healthcare recruiter", "real estate analyst", "enterprise software engineer", "consumer marketing manager"]) {
    const parsed = read(sentence);
    assert.equal(parsed.filters.q, sentence);
    assert.equal(parsed.topic, null);
    assert.equal(parsed.filters.location, null);
    assert.equal(parsed.filters.country, null);
  }
});

function readValues(sentence: string) {
  const parsed = read(sentence);
  const set = Object.fromEntries(Object.entries(parsed.filters).filter(([, value]) => value));
  return parsed.topic ? { ...set, topic: parsed.topic } : set;
}

test("a company field after jobs in must be the whole name before a connector or the end", () => {
  assert.deepEqual(readValues("sales roles in consumer goods"), { role_family: "GTM", location: "consumer goods" });
  assert.deepEqual(readValues("marketing jobs in consumer products"), { role_family: "GTM", location: "consumer products" });
  assert.deepEqual(readValues("jobs in real estate finance"), { q: "real estate finance" });
  assert.deepEqual(readValues("I want sales jobs in artificial intelligence and robotics"), {
    role_family: "GTM",
    topic: "artificial intelligence and robotics",
  });
});

test("company fields before jobs ignore a wish before the name", () => {
  assert.deepEqual(readValues("head of consumer jobs"), { q: "head of consumer" });
  assert.deepEqual(readValues("head of consumer jobs in Boston"), { q: "head of consumer", location: "Boston" });
  assert.deepEqual(readValues("senior consumer roles"), { q: "senior consumer" });
  assert.deepEqual(readValues("product designer consumer roles"), { q: "product designer consumer" });
  assert.deepEqual(readValues("nurse healthcare jobs"), { q: "nurse healthcare" });
  assert.deepEqual(readValues("Remote Enterprise Software jobs"), { remote_status: "Remote", topic: "Enterprise Software" });
  assert.deepEqual(readValues("show me Consumer jobs in Boston"), { location: "Boston", topic: "Consumer" });
  assert.deepEqual(readValues("Healthcare jobs in Boston"), { location: "Boston", topic: "Healthcare" });
});
