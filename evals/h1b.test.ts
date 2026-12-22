import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { Miniflare } from "miniflare";
import { completeSponsors, MAX_SPONSORS, pastH1b, readSponsors, saveSponsors, type H1bSponsor } from "../lib/h1b";

const PERIOD = "US government records, October 2024 to September 2026";
const sponsor = (domain: string, over: Partial<H1bSponsor> = {}): H1bSponsor => ({
  domain, employer: "Acme Labs, Inc.", requests: 3, last_request: "2026-06-09", approved: 2, last_approved_year: 2026, ...over,
});

test("past H-1B is a dated fact, and a half import never says 'no record found'", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response() } }", d1Databases: { DB: "h1b" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  assert.equal(await pastH1b(db, ["acme.com"]), null, "nothing is loaded");

  await saveSponsors(db, "run-1", [sponsor("acme.com"), sponsor("asked.com", { approved: 0, last_approved_year: null })]);
  assert.equal(await pastH1b(db, ["acme.com"]), null, "the import is not complete");
  assert.deepEqual(await completeSponsors(db, "run-1", 3, PERIOD), { complete: false, saved: 2, expected: 3 });
  assert.equal(await pastH1b(db, ["acme.com"]), null);
  assert.equal((await completeSponsors(db, "run-1", 2, PERIOD)).complete, true);

  const line = await pastH1b(db, ["acme.com", "asked.com", "new.com"]);
  assert.equal(line!("acme.com"), "2 approved, latest in fiscal 2026 (Acme Labs, Inc.)");
  assert.equal(line!("asked.com"), "asked to sponsor, latest 2026-06; no approval found (Acme Labs, Inc.)");
  assert.equal(line!("new.com"), `no record found, ${PERIOD}`);

  await saveSponsors(db, "run-2", [sponsor("acme.com", { approved: 5 })]);
  await completeSponsors(db, "run-2", 1, PERIOD);
  assert.match((await pastH1b(db, ["asked.com"]))!("asked.com"), /^no record found/, "a new run replaces the old one");
});

test("the saved records pass the import check", async () => {
  const rows = gunzipSync(await readFile("data/h1b-sponsors.jsonl.gz")).toString().trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(rows.length > 70_000);
  for (let start = 0; start < rows.length; start += MAX_SPONSORS) assert.ok(readSponsors(rows.slice(start, start + MAX_SPONSORS)), `rows from ${start}`);
  assert.equal(readSponsors([sponsor("acme.com", { approved: 0 })]), null, "no approvals cannot have an approval year");
  assert.ok(!rows.some((row) => ["gmail.com", "yahoo.com", "outlook.com"].includes(row.domain)));
});
