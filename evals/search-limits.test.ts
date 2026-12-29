import assert from "node:assert/strict";
import test from "node:test";
import { JobSearchError, MAX_TEXT, parseJobSearch, resolveExcludedCompanies } from "../lib/job-search";

const read = (q: string) => parseJobSearch(new URLSearchParams({ q }));
/** Text of the longest length that a search takes: a start, then one piece again and again. */
const long = (start: string, piece: string, end = "") => `${start}${piece.repeat(MAX_TEXT)}`.slice(0, MAX_TEXT - end.length) + end;

test("reading the longest search text takes a short time", () => {
  const starts = ["", "engineer in x", "i was ", "i used to be a ", "sales at a ", "startups that ", "my first ", "$", "3 years ", "i ", "in ", "former "];
  const pieces = [",", " ,", ", ", ".", "a", "a-", "a ", "or ", "and ", ", or ", "in ", "at ", "in an ", "the ", "with ", "i have ", "2 ", "1,000", "new ", "last ", "to ", "from ", "ai ", "ai,", "remote or ", "New York ", "New York, ", "that ", "startup ", "recently ", "visa ", "job ", "&", "-", "\"", "(", "\u0000", "i was a "];
  let slowest = { ms: 0, text: "" };
  for (const start of starts) for (const piece of pieces) for (const end of ["", "y", " want"]) {
    const text = long(start, piece, end);
    const from = performance.now();
    read(text);
    const ms = performance.now() - from;
    if (ms > slowest.ms) slowest = { ms, text: text.slice(0, 40) };
  }
  if (process.env.SHOW) console.log(slowest);
  assert.ok(slowest.ms < 500, `${slowest.ms} ms for ${slowest.text}`);
});

test("text over the limit gets a clear answer", () => {
  assert.throws(() => read("a".repeat(MAX_TEXT + 1)), JobSearchError);
  assert.throws(() => parseJobSearch(new URLSearchParams({ location: "a".repeat(MAX_TEXT + 1) })), JobSearchError);
  assert.throws(() => parseJobSearch(new URLSearchParams({ exclude_companies: "a".repeat(101) })), JobSearchError);
  assert.equal(parseJobSearch(new URLSearchParams({ location: "New   York" })).location, "New York");
});

test("the end of a place and a past job are read as before", () => {
  assert.equal(read("engineer in Springfield, or").location, "Springfield");
  assert.equal(read("engineer in Springfield ,;. and").location, "Springfield");
  assert.equal(read("I was a nurse and want sales").q ?? null, read("sales").q ?? null);
});

test("excluded companies are found by name, address or id", () => {
  const companies = [{ id: "c1", name: "Acme, Inc.", slug: "acme", domain: "acme.com" }, { id: "c2", name: "Acme", slug: "acme-2", domain: "acme.io" }];
  assert.deepEqual(resolveExcludedCompanies(["ACME", "acme.io", "Orbit"], companies), { ids: ["c1", "c2"], unknown: ["Orbit"] });
});
