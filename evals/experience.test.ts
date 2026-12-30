import assert from "node:assert/strict";
import test from "node:test";
import { postingsHref, readPostingsFilters } from "../lib/home/postings-shared";
import { yearsThatFit } from "../lib/my-years";

test("the years of the reader and unstated stay in the page address", () => {
  for (const years of ["0", "4", "10"]) {
    const href = `/postings?my_years=${years}&unstated=1`;
    assert.equal(postingsHref(readPostingsFilters(new URLSearchParams(href.split("?")[1]))), href);
  }
  for (const wrong of ["11", "-1", "2.5", "x"]) assert.equal(readPostingsFilters(new URLSearchParams({ my_years: wrong })).myYears, "");
});

test("a person fits jobs that ask for their years or up to 2 fewer", () => {
  assert.deepEqual([0, 1, 2, 3, 5, 10].map(yearsThatFit), [
    { from: 0, to: 1 }, { from: 0, to: 1 }, { from: 0, to: 2 }, { from: 1, to: 3 }, { from: 3, to: 5 }, { from: 8, to: null },
  ]);
});
