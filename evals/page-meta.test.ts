import assert from "node:assert/strict";
import test from "node:test";
import { siteOrigin } from "../lib/connect-agent";
import { companyMeta, jobMeta, sitemapXml } from "../lib/page-meta";

const job = { id: "j1", title: "Chief of Staff", location: "New York", remoteStatus: "See posting", compensation: "$120K–$150K", status: "verified_open",
  publishedAt: "2026-12-20T10:00:00.000Z", company: { name: "Acme", stage: "Not published" } };

test("a job and a company have their own title and preview, from known facts only", () => {
  const meta = jobMeta(job);
  assert.equal(meta.title, "Chief of Staff at Acme | OH SHI");
  assert.equal(meta.description, "New York · $120K–$150K · Posted 2026-12-20 · Read from Acme's own job board");
  assert.equal(meta.openGraph?.title, meta.title);
  assert.equal(meta.robots, undefined);
  assert.deepEqual(jobMeta({ ...job, status: "verified_closed" }).robots, { index: false }, "a closed job stays out of search results");
  const company = companyMeta({ slug: "acme", name: "Acme", sector: "Other", stage: "Seed", latestFundingLabel: "Not published", openJobCount: 1 });
  assert.equal(company.title, "Acme: 1 open job | OH SHI");
  assert.equal(company.description, "1 open job at Acme · Seed · Hiring history and signals");
});

test("the sitemap holds full addresses and safe text", () => {
  const xml = sitemapXml("https://ohshi.work", [{ path: "/" }, { path: "/job/a&b", changed: "2026-12-20T10:00:00Z" }, { path: "/x", changed: "bad" }]);
  assert.match(xml, /<url><loc>https:\/\/ohshi\.work\/job\/a&amp;b<\/loc><lastmod>2026-12-20<\/lastmod><\/url>/);
  assert.match(xml, /<url><loc>https:\/\/ohshi\.work\/x<\/loc><\/url>/);
});

test("full links name the public address, whatever address the visitor used", () => {
  // Cloudflare stores one copy of an answer for both addresses.
  assert.equal(siteOrigin("https://ohshi.lpbangun.workers.dev/skill.md"), "https://ohshi.work");
  assert.equal(siteOrigin("https://ohshi.work/llms.txt"), "https://ohshi.work");
  assert.equal(siteOrigin("http://localhost:3000/find?q=x"), "http://localhost:3000");
});
