import assert from "node:assert/strict";
import test from "node:test";
import { holdsTitle, normalizeWords, parseQueryMatch, titleForm, wordIndexQuery } from "../lib/job-query-match";

test("normalizeWords lowercases, keeps unicode letters and numbers, and splits punctuation", () => {
  assert.equal(normalizeWords("  Senior  Software-Engineer, R&D!! "), "senior software engineer r d");
  assert.equal(normalizeWords("Développeuse / Montréal"), "développeuse montréal");
  assert.equal(normalizeWords("C++ O'Brien 2026"), "c o brien 2026");
  assert.equal(normalizeWords(""), "");
});

test("titleForm changes a trailing engineering role to engineer", () => {
  assert.equal(titleForm("GTM engineering"), "GTM engineer");
  assert.equal(titleForm("software engineering"), "software engineer");
  assert.equal(titleForm("GTM engineer"), "GTM engineer");
  assert.equal(titleForm("engineering manager"), "engineering manager");
  assert.equal(titleForm("engineering"), "engineer");
});

test("parseQueryMatch turns words and synonyms into required term groups", () => {
  assert.deepEqual(parseQueryMatch("engineer"), [
    { phrase: "engineer", groups: [[" engineer"]] },
  ]);
  assert.deepEqual(parseQueryMatch("product designer"), [
    { phrase: "product designer", groups: [[" product"], [" designer"]] },
  ]);
  assert.deepEqual(parseQueryMatch("senior software engineer"), [
    { phrase: "senior software engineer", groups: [[" software engineer", " swe "], [" senior"]] },
  ]);
  assert.deepEqual(parseQueryMatch("chief of staff"), [
    { phrase: "chief of staff", groups: [[" chief of staff"]] },
  ]);
});

test("an empty query or a query of only filler words has no alternatives", () => {
  assert.deepEqual(parseQueryMatch(""), []);
  assert.deepEqual(parseQueryMatch("   "), []);
  assert.deepEqual(parseQueryMatch("find me the best jobs"), []);
  assert.deepEqual(parseQueryMatch("a job"), []);
});

test("\"or\" and commas split a query into alternatives", () => {
  const expected = [
    { phrase: "sales", groups: [[" sales "]] },
    { phrase: "marketing", groups: [[" marketing"]] },
  ];
  assert.deepEqual(parseQueryMatch("sales or marketing"), expected);
  assert.deepEqual(parseQueryMatch("SALES OR Marketing"), expected);
  assert.deepEqual(parseQueryMatch("SALES, Marketing"), expected);
  assert.deepEqual(parseQueryMatch("sales,marketing"), expected);
});

test("punctuation splits words and short terms match as whole words", () => {
  assert.deepEqual(parseQueryMatch("C++ Engineer, R&D"), [
    { phrase: "c engineer", groups: [[" c "], [" engineer"]] },
    { phrase: "r d", groups: [[" r "], [" d "]] },
  ]);
});

test("a synonym expands to every name for the same role", () => {
  const [alternative] = parseQueryMatch("SDR");
  assert.equal(alternative.phrase, "sdr");
  assert.deepEqual(alternative.groups, [[
    " sales development representative",
    " sales development rep",
    " sdr ",
    " business development representative",
    " business development rep",
    " bdr ",
  ]]);
  assert.equal(holdsTitle("Sales Development Representative", ["sdr"]), true);
  assert.equal(holdsTitle("Account Executive", ["sdr"]), false);
});

test("wordIndexQuery asks the word index for word starts with every idea required", () => {
  assert.equal(wordIndexQuery(parseQueryMatch("engineer")), '(("engineer" *))');
  assert.equal(wordIndexQuery(parseQueryMatch("senior software engineer")),
    '(("software engineer" * OR "swe" *) AND ("senior" *))');
  assert.equal(wordIndexQuery(parseQueryMatch("sales or marketing")),
    '(("sales" *)) OR (("marketing" *))');
});

test("holdsTitle matches the words of a name in any order and accepts any of the names", () => {
  assert.equal(holdsTitle("Designer, Product", ["product designer"]), true);
  assert.equal(holdsTitle("Product Engineer", ["product designer"]), false);
  assert.equal(holdsTitle("Head of Design", ["head of people", "head of design"]), true);
  assert.equal(holdsTitle("SWE", ["software engineer"]), true);
});

test("short words match a whole word, longer words may match a word start", () => {
  assert.equal(holdsTitle("Development Manager", ["pm"]), false);
  assert.equal(holdsTitle("Product Manager", ["pm"]), true);
  assert.equal(holdsTitle("PM", ["pm"]), true);
  assert.equal(holdsTitle("Salesforce Administrator", ["sales"]), false);
  assert.equal(holdsTitle("Sales Manager", ["sales"]), true);
  assert.equal(holdsTitle("Agentic Engineer", ["agent"]), true);
});
