import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { COLLECT, firstFonts } from "../build/font-preloads";
import { allJobs, FIRST_JOBS, firstJobs } from "../lib/home/home-lists";
import { ago, dayWord, nearDay } from "../lib/home/when";
import type { NewPostingGroup } from "../lib/home/new-postings-pick";

const NOW = Date.parse("2026-12-28T15:00:00Z");
const role = (id: string, publishedAt: string) => ({ id, title: `Role ${id}`, locations: ["New York, NY"], pay: "", publishedAt, family: "Engineering", remote: false });
const week: NewPostingGroup[] = Array.from({ length: 40 }, (_, index) => ({
  company: `Company ${index}`, slug: `company-${index}`, domain: `c${index}.ai`, stage: "", count: 2,
  roles: [role(`${index}-a`, new Date(NOW - index * 3_600_000).toISOString()), role(`${index}-b`, new Date(NOW - index * 3_600_000 - 86_400_000).toISOString())],
}));

test("the page carries the first rows only, and they are the same as the first rows of the full list", () => {
  const first = firstJobs(week, NOW), full = allJobs(week);
  assert.equal(first.rows.length, FIRST_JOBS);
  assert.equal(first.total, 40);
  assert.equal(full.length, 40);
  first.rows.forEach((row, index) => {
    const { roles: [newest, ...rest], ...company } = full[index];
    assert.deepEqual(row, { company, role: newest, more: rest.length });
  });
  assert.deepEqual(first.families, ["Engineering"]);
});

test("the day menu counts every role of the full list, newest day first", () => {
  const { days } = firstJobs(week, NOW), counts = new Map<string, number>();
  for (const one of allJobs(week).flatMap((row) => row.roles)) counts.set(one.day.key, (counts.get(one.day.key) || 0) + 1);
  assert.deepEqual(new Map(days.map(({ day, roles }) => [day.key, roles])), counts);
  assert.deepEqual(days[0].day, { key: "28/12/2026", number: "28", month: "December", word: "Monday" });
});

test("the words for a time follow the clock that reads them, so a stored page stays right", () => {
  const posted = "2026-12-28T15:00:00Z", later = NOW + 70 * 60_000, midnight = Date.parse("2026-12-29T05:01:00Z");
  assert.deepEqual([ago(posted, NOW), ago(posted, later), ago(posted, NOW + 49 * 3_600_000)], ["just now", "1 h ago", "2 d ago"]);
  assert.deepEqual([nearDay("28/12/2026", NOW), nearDay("28/12/2026", midnight), nearDay("26/12/2026", NOW)], ["Today", "Yesterday", ""]);
  assert.deepEqual([dayWord(posted, NOW), dayWord(posted, midnight), dayWord("2026-12-12T17:00:00Z", NOW), dayWord("yesterday", NOW)], ["today", "yesterday", "12 Dec", "yesterday"]);
});

test("only the Latin letters of the two main fonts load first", async () => {
  const face = (family: string, range: string) => `@font-face { font-family: '${family}'; src: url(/${family.split(" ")[0]}-${range.slice(0, 6)}.woff2); unicode-range: ${range}, U+20AC; }`;
  const kept = firstFonts([face("Public Sans", "U+0000-00FF"), face("Public Sans", "U+0100-02BA"), face("IBM Plex Mono", "U+0000-00FF"), face("Schibsted Grotesk", "U+0000-00FF")].join("\n"));
  assert.deepEqual(kept.match(/url\([^)]*\)/g), ["url(/Public-U+0000.woff2)", "url(/Schibsted-U+0000.woff2)"]);
  assert.ok((await readFile("node_modules/vinext/dist/shims/font-google-base.js", "utf8")).includes(COLLECT), "vinext still has the line that the build changes");
});
