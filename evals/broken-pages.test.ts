import assert from "node:assert/strict";
import test from "node:test";
import { atsEvidenceUrlsFromHtml } from "../lib/ats-adapters";
import { websiteFromJobText } from "../lib/board-website";
import { browserEnv } from "../lib/browser-env.mjs";
import { rolesFromCareersPage } from "../lib/careers-page-roles";
import { fundingLinksFromHtml } from "../lib/funding-discovery";
import { locationCountries } from "../lib/job-normalization";
import { readJobRequirements } from "../lib/job-requirements";
import { readablePage } from "../lib/page-text";
import { postingPlainText } from "../lib/pay-range";
import { postingKind } from "../lib/posting-kind";
import { linksFromHtml, robotsAllows, sitemapUrlsFromRobots, urlsFromSitemap } from "../lib/public-web";
import { htmlToText } from "../lib/radar/free-check/text";
import { homepageProfile } from "../lib/radar/funding-stage";
import { nextRoleOf } from "../lib/radar/next-roles";
import { rssItems } from "../lib/radar/news";
import { repostKey } from "../lib/radar/reposts";
import { textProof } from "../lib/startup-proof";
import { parseStructuredCareerPage } from "../lib/structured-career-page";

const SIZE = 1_000_000;
const fill = (piece: string, size = SIZE) => piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
const PAGES = ["<", "<a ", "<a href=x>", "<a href=\"x\">", "<a href=\"x\" ", "<script", "<script>", "<nav ", "<h1>", "<h2>y", "<meta ", "<title>", "<item>", "<!--", " ", "\n", "<p class=\"x\" ", "href=\"", "&lt;p ", "Apply now "];
const url = "https://acme.com/careers";
const READERS: Array<[string, (html: string) => unknown]> = [
  ["links", (html) => linksFromHtml(html, url)], ["boards", (html) => atsEvidenceUrlsFromHtml(html, url)],
  ["job data", (html) => parseStructuredCareerPage(html, url)], ["roles", (html) => rolesFromCareersPage(html, url)],
  ["funding", (html) => fundingLinksFromHtml(html, url)], ["text", htmlToText], ["profile", homepageProfile],
  ["news", rssItems], ["sitemap", urlsFromSitemap],
];

function quick(name: string, limit: number, work: () => unknown) {
  const from = performance.now();
  work();
  const ms = performance.now() - from;
  if (process.env.SHOW && ms > limit / 4) console.log(name, Math.round(ms));
  assert.ok(ms < limit, `${name}: ${Math.round(ms)} ms`);
}

for (const piece of PAGES) test(`a broken page of ${JSON.stringify(piece)} takes a short time`, () => {
  let html: string;
  try { html = readablePage(fill(piece)); } catch (error) { assert.match(String(error), /not_readable/); return; }
  for (const [name, read] of READERS) quick(name, 8_000, () => {
    try { read(html); } catch (error) { assert.match(String(error), /not_readable/); }
  });
});

test("a normal page stays as it is", () => {
  const page = `<html><script type="application/ld+json">{"a":"<b>"}</script><h1>Jobs</h1>\n  <a href="/x">One</a><svg></svg></html>`;
  assert.equal(readablePage(page), page);
  // The content of a very long tag is still there.
  const long = `<div data-x="${"y".repeat(8_000)} https://jobs.ashbyhq.com/acme"><p>z</p>`;
  assert.match(readablePage(long), /https:\/\/jobs\.ashbyhq\.com\/acme"><p>z/);
});

test("broken posting text takes a short time", () => {
  for (const piece of ["<", "&lt;p ", "<p ", " ", "a.", "a-", "- ", "(", "general ", "$1 ", "no ", "experience ", "no experience needed with "]) {
    const text = fill(piece, 300_000);
    quick(`requirements ${piece}`, 3_000, () => readJobRequirements(text));
    quick(`pay ${piece}`, 3_000, () => postingPlainText(text));
    quick(`proof ${piece}`, 3_000, () => textProof([text]));
    quick(`website ${piece}`, 3_000, () => websiteFromJobText([text], ["Acme"]));
    quick(`place ${piece}`, 1_000, () => locationCountries(text));
    quick(`kind ${piece}`, 1_000, () => postingKind(text));
    quick(`next role ${piece}`, 1_000, () => nextRoleOf(text));
    quick(`repost ${piece}`, 1_000, () => repostKey(text));
  }
});

test("robots rules with many stars are read in one pass", () => {
  const rules = `User-agent: *\nDisallow: /${"*a".repeat(5_000)}b$\nDisallow: /private\nAllow: /private/open*.html$\n${" ".repeat(100_000)}x`;
  quick("robots", 1_000, () => robotsAllows(rules, `/${"a".repeat(20_000)}`));
  quick("sitemap line", 1_000, () => sitemapUrlsFromRobots(fill("\n")));
  assert.equal(robotsAllows(rules, "/private/x"), false);
  assert.equal(robotsAllows(rules, "/private/open/a.html"), true);
  assert.equal(robotsAllows(rules, "/private/open/a.html?x"), false);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/a.pdf"), false);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /$", "/a"), true);
});

test("the browser does not get keys or tokens", () => {
  assert.deepEqual(browserEnv({ PATH: "/bin", OH_SHI_INGEST_TOKEN: "x", LLM_API_KEY: "x", HOME: "/h" }), { PATH: "/bin", HOME: "/h" });
});
