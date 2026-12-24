import assert from "node:assert/strict";
import test from "node:test";
import { applyAnswer, boardListKey, fromCsv, isDue, mergeSource, summarizeJobs, toCsv, type BoardRow } from "../lib/board-list";
import { isExactWebsite, websiteFromJobLinks, websiteFromJobText } from "../lib/board-website";
import type { NormalizedJob } from "../lib/ats-adapters";

const job = (location: string, publishedAt: string | null) => ({ title: "Account Executive", location, remoteStatus: "On-site", publishedAt }) as NormalizedJob;

test("board list merges sources by board, ignoring letter case", () => {
  const rows = new Map<string, BoardRow>();
  mergeSource(rows, "ohshi", [{ provider: "ashby", board: "Edison Scientific" }, { provider: "yc", board: "axiom-ai" }], "2026-12-23");
  const added = mergeSource(rows, "storesignal", [
    { provider: "ashby", board: "edison scientific", name: "Edison" },
    { provider: "greenhouse", board: "embed" },
    { provider: "lever", board: "gopuff" },
  ], "2026-12-24");
  assert.deepEqual([...rows.keys()], ["ashby:edison scientific", "lever:gopuff"]);
  assert.deepEqual(added.map((row) => row.board), ["gopuff"]);
  const edison = rows.get("ashby:edison scientific");
  assert.deepEqual(edison?.sources, ["ohshi", "storesignal"]);
  assert.equal(edison?.name, "Edison");
  assert.equal(edison?.firstSeen, "2026-12-23");
});

test("board list counts US and Canada jobs and the new ones of the last 7 days", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const answer = summarizeJobs([
    job("New York, NY, United States", "2026-12-20T00:00:00Z"),
    job("Toronto, Ontario, Canada", "2026-10-01T00:00:00Z"),
    job("Austin, TX, United States", null),
  ], 4, now);
  assert.deepEqual(answer, { status: "hiring", usCaJobs: 3, usCaNew7d: 1, newestPosted: "2026-12-20" });
  assert.equal(summarizeJobs([], 12, now).status, "abroad");
  assert.equal(summarizeJobs([], 0, now).status, "empty");
});

test("a failed request changes nothing; clear answers record a change once", () => {
  const rows = new Map<string, BoardRow>();
  const [row] = mergeSource(rows, "ohshi", [{ provider: "ashby", board: "acme" }], "2026-12-01");
  assert.equal(isDue(row, "2026-12-01"), true);
  assert.equal(applyAnswer(row, { status: "empty", usCaJobs: 0, usCaNew7d: 0, newestPosted: "" }, "2026-12-01"), null);
  assert.equal(isDue(row, "2026-12-07"), false);
  assert.equal(isDue(row, "2026-12-08"), true);
  const hiring = { status: "hiring", usCaJobs: 2, usCaNew7d: 2, newestPosted: "2026-12-08" } as const;
  assert.equal(applyAnswer(row, hiring, "2026-12-08")?.change, "started_hiring");
  assert.equal(row.statusChanged, "2026-12-08");
  assert.equal(applyAnswer({ ...row, status: "empty" }, { ...hiring, status: "abroad", usCaJobs: 0 }, "2026-12-09"), null);
  assert.equal(applyAnswer({ ...row }, { ...hiring, status: "abroad", usCaJobs: 0 }, "2026-12-09")?.change, "stopped_hiring");
  assert.equal(applyAnswer(row, { status: "failed" }, "2026-12-09"), null);
  assert.equal(row.status, "hiring");
  assert.equal(row.lastChecked, "2026-12-08");
  assert.equal(isDue(row, "2026-12-09"), true);
  assert.equal(applyAnswer(row, { status: "gone" }, "2026-12-09")?.change, "gone");
  assert.equal(row.usCaJobs, 0);
});

test("board list survives a round trip through CSV", () => {
  const rows = new Map<string, BoardRow>();
  mergeSource(rows, "ohshi", [{ provider: "ashby", board: "acme, inc", name: 'Acme "A", Inc.' }], "2026-12-23");
  const read = fromCsv(toCsv(rows.values()));
  assert.deepEqual(read.get(boardListKey("ashby", "Acme, Inc")), rows.get("ashby:acme, inc"));
});

test("board website comes from job links or from a site with the company's name", () => {
  assert.equal(websiteFromJobLinks(["https://careers.roblox.com/jobs/1", "https://careers.roblox.com/jobs/2"]), "roblox.com");
  assert.equal(websiteFromJobLinks(["https://job-boards.greenhouse.io/acme/jobs/1"]), "");
  const text = "&lt;a href=&quot;https://www.forbes.com/list&quot;&gt; and &lt;a href=&quot;https://www.wisetack.com/about&quot;&gt;";
  assert.equal(websiteFromJobText([text], ["wisetack", "Wisetack"]), "wisetack.com");
  assert.equal(websiteFromJobText(["Our partner is deloitte.com, see avmaplit.com"], ["shawnee", "Shawnee Animal Hospital"]), "");
  assert.equal(websiteFromJobText(["mail jobs@du.co or visit glassdoor.co.uk"], ["duco", "Duco"]), "du.co");
  assert.equal(websiteFromJobText(["/action-garage-logo.png and jobs%40actiongarage.com"], ["action", "Action Garage"]), "actiongarage.com");
  assert.equal(isExactWebsite("figma.com", ["figma", "Figma"]), true);
  assert.equal(isExactWebsite("hear.com", ["hearcom", "Hear.com US"]), true);
  assert.equal(isExactWebsite("currentagency.com", ["current", "Current"]), false);
});
