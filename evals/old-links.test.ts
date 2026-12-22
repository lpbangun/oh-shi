import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { Miniflare } from "miniflare";
import { findOldJob, MAX_OLD_LINKS, readOldLinks, saveOldLinks, type OldJobLink } from "../lib/old-link-store";
import { oldSearchTarget } from "../lib/old-search";

const link = (over: Partial<OldJobLink>): OldJobLink => ({
  old_id: "job_acme_1", provider: "ashby", source_id: "ashby:acme", external_id: "p-1", title: "Engineer",
  company_name: "Acme", company_domain: "acme.com", url: "https://jobs.ashbyhq.com/acme/p-1", ...over,
});

test("an old job link finds the same posting, and never a posting of another company", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "old-links" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  assert.equal(await findOldJob(db, "job_acme_1"), null, "before the import, an old link is only unknown");
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, slug TEXT, domain TEXT)"),
    db.prepare("CREATE TABLE jobs (id TEXT, company_id TEXT, provider TEXT, source_id TEXT, external_id TEXT, status TEXT)"),
    db.prepare("INSERT INTO companies VALUES ('a', 'acme', 'acme.com'), ('b', 'other', 'other.com')"),
    db.prepare(`INSERT INTO jobs VALUES ('new-1', 'a', 'ashby', 'ashby:acme', 'p-1', 'verified_open'),
      ('new-2', 'a', 'ashby', 'ashby:acme-inc', 'p-2', 'verified_open'), ('new-3', 'b', 'ashby', 'ashby:other', 'p-3', 'verified_open')`),
  ]);
  const links = [link({}), link({ old_id: "moved", external_id: "p-2" }), link({ old_id: "namesake", external_id: "p-3" }),
    link({ old_id: "unknown", external_id: "p-9", source_id: "ashby:gone", company_domain: "gone.com", company_name: "Gone" })];
  assert.equal(await saveOldLinks(db, links), 4);
  await saveOldLinks(db, links); // Safe to run again.
  assert.equal((await findOldJob(db, "job_acme_1"))?.jobId, "new-1");
  assert.equal((await findOldJob(db, "moved"))?.jobId, "new-2", "the board has another name now");
  assert.deepEqual(await findOldJob(db, "namesake"), { jobId: null, title: "Engineer", companyName: "Acme", companySlug: "acme", url: links[0].url });
  assert.equal((await findOldJob(db, "unknown"))?.companySlug, null);
  assert.equal(await findOldJob(db, "never-existed"), null);
});

test("the saved file of old links passes the import check", async () => {
  const rows = gunzipSync(await readFile("data/old-job-links.jsonl.gz")).toString().split("\n").map((line) => JSON.parse(line));
  assert.ok(rows.length > 12_000);
  assert.equal(new Set(rows.map((row) => row.old_id)).size, rows.length);
  for (let start = 0; start < rows.length; start += MAX_OLD_LINKS) assert.ok(readOldLinks(rows.slice(start, start + MAX_OLD_LINKS)));
  assert.equal(readOldLinks([link({ url: "javascript:alert(1)" })]), null);
  assert.equal(readOldLinks([]), null);
});

test("an old search link opens the postings page with the same words", () => {
  const target = (path: string) => oldSearchTarget(new URL(path, "https://ohshi.work"));
  assert.equal(target("/?q=chief+of+staff&role_family=Operations&page=3"), "/postings?q=chief+of+staff&role_family=Operations");
  assert.equal(target("/"), null);
  assert.equal(target("/?utm_source=x"), null);
  assert.equal(target("/postings?q=x"), null);
});
