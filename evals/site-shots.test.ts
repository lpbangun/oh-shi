import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { logoColours } from "../lib/home/logo-colour";
import { missingSmall, readShot, readShotDomains, readSmallShot, saveShot, saveSmallShot, shotUrl, SITE_SHOTS_SCHEMA, SMALL_SHOTS_SCHEMA, validateShot, wantedShots, type SiteShot } from "../lib/home/site-shots";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  const db = { prepare(sql: string) {
    const bound = (args: Array<string | number | null>) => ({
      bind: (...next: Array<string | number | null>) => bound(next),
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
    });
    return bound([]);
  } };
  return { sqlite, db: db as unknown as D1Database };
}
const NOW = new Date("2026-12-24T12:00:00Z");
const picture = (domain: string, over: Partial<SiteShot> = {}): SiteShot => ({ domain, type: "image/webp", image: "UklGRabcd", takenAt: "2026-12-24T00:00:00.000Z", ...over });

test("a failed try keeps the picture that we have, and an empty database has none", async () => {
  const { db } = database();
  assert.deepEqual(await readShotDomains(db), []);
  await saveShot(db, picture("acme.ai"));
  await saveShot(db, picture("acme.ai", { image: null, type: "" }));
  await saveShot(db, picture("shy.ai", { image: null, type: "" }));
  assert.deepEqual(await readShotDomains(db), ["acme.ai"]);
  assert.deepEqual({ ...await readShot(db, "acme.ai") }, { type: "image/webp", image: "UklGRabcd" });
  assert.equal(await readShot(db, "shy.ai"), null);
  const shots = new Set(["acme.ai"]);
  assert.equal(shotUrl(shots, "acme.ai"), "/site-shots/acme.ai.webp");
  assert.equal(shotUrl(shots, "shy.ai"), null);
});

test("only a WebP picture of a public domain is stored", () => {
  assert.equal(typeof validateShot(picture("acme.ai")), "object");
  assert.equal(validateShot(picture("localhost")), "domain");
  assert.equal(validateShot(picture("acme.ai", { type: "text/html" })), "type");
  assert.equal(validateShot(picture("acme.ai", { image: "PGh0bWw+" })), "image");
  assert.equal(validateShot(picture("acme.ai", { takenAt: "soon" })), "takenAt");
  assert.equal(validateShot(null), "domain");
});

test("the job asks for early signals first, then large raises, then new jobs, and skips what it has", async () => {
  const { db, sqlite } = database();
  sqlite.exec(`CREATE TABLE hiring_statements (company_domain TEXT, hidden INTEGER, posted_at TEXT);
    CREATE TABLE raises (company_domain TEXT, amount_usd INTEGER, announced_on TEXT, country TEXT);
    CREATE TABLE companies (id TEXT, domain TEXT);
    CREATE TABLE jobs (company_id TEXT, status TEXT, published_at TEXT);
    INSERT INTO hiring_statements VALUES ('signal.ai', 0, '2026-12-20T00:00:00Z'), ('hidden.ai', 1, '2026-12-20T00:00:00Z'), ('old.ai', 0, '2026-11-01T00:00:00Z');
    INSERT INTO raises VALUES ('small.ai', 1000000, '2026-12-20', 'US'), ('large.ai', 90000000, '2026-12-10', NULL), ('have.ai', 95000000, '2026-12-10', 'US'), ('shy.ai', 95000000, '2026-12-10', 'US'), ('abroad.ai', 95000000, '2026-12-10', 'FR');
    INSERT INTO companies VALUES ('1', 'jobs.ai'), ('2', 'large.ai');
    INSERT INTO jobs VALUES ('1', 'verified_open', '2026-12-23T00:00:00Z'), ('2', 'verified_open', '2026-12-23T00:00:00Z');`);
  await saveShot(db, picture("have.ai"));
  await saveShot(db, picture("shy.ai", { image: null, takenAt: "2026-12-20T00:00:00.000Z" }));
  assert.deepEqual(await wantedShots(db, 10, NOW), ["signal.ai", "large.ai", "small.ai", "jobs.ai"]);
  assert.deepEqual(await wantedShots(db, 2, NOW), ["signal.ai", "large.ai"]);
  const later = new Date("2027-01-12T12:00:00Z");
  sqlite.exec("UPDATE raises SET announced_on = '2027-01-10' WHERE company_domain IN ('shy.ai', 'have.ai')");
  assert.deepEqual(await wantedShots(db, 10, later), ["shy.ai", "small.ai"], "a site that refused is tried again after 21 days, a good picture stays 90");
});

test("a small picture stands beside the large one, and never outlives it", async () => {
  const { db } = database();
  await saveShot(db, picture("acme.ai"));
  assert.deepEqual(await missingSmall(db, 10), ["acme.ai"]);
  assert.deepEqual({ ...await readSmallShot(db, "acme.ai") }, { type: "image/webp", image: "UklGRabcd", whole: true }, "the large one stands in");
  await saveSmallShot(db, "acme.ai", "UklGRsmal");
  await saveSmallShot(db, "nobody.ai", "UklGRsmal");
  assert.deepEqual(await missingSmall(db, 10), []);
  assert.deepEqual({ ...await readSmallShot(db, "acme.ai") }, { type: "image/webp", image: "UklGRsmal", whole: false });
  assert.equal(await readSmallShot(db, "nobody.ai"), null);
  await saveShot(db, picture("acme.ai", { image: null, type: "" }));
  assert.equal((await readSmallShot(db, "acme.ai"))?.whole, false, "a failed try keeps both");
  await saveShot(db, picture("acme.ai", { image: "UklGRnewx" }));
  assert.equal((await readSmallShot(db, "acme.ai"))?.image, "UklGRnewx", "a new picture drops the old small one");
  await saveShot(db, picture("acme.ai", { image: "UklGRnewx", small: "UklGRnews" }));
  assert.equal((await readSmallShot(db, "acme.ai"))?.image, "UklGRnews");
  assert.equal(validateShot(picture("acme.ai", { small: "PGh0bWw+" })), "small");
  await saveShot(db, picture("recofeed.com"));
  assert.deepEqual(await missingSmall(db, 10), [], "a picture that shows people gets no small form");
  await saveSmallShot(db, "recofeed.com", "UklGRsmal");
  assert.equal(await readSmallShot(db, "recofeed.com"), null, "and an old small form is never sent");
});

test("migrations 0033 and 0039 are the statements that the code uses", async () => {
  const plain = (sql: string) => sql.replace(/^--.*$/gm, "").replace(/[\s;]+/g, " ").trim();
  assert.equal(plain(await readFile("drizzle/0033_site_shots.sql", "utf8")), plain(SITE_SHOTS_SCHEMA));
  assert.equal(plain(await readFile("drizzle/0039_site_shots_small.sql", "utf8")), plain(SMALL_SHOTS_SCHEMA));
});

test("the logo panel takes the main colour of the logo, and a white logo gets a dark tile", () => {
  const pixels = (...parts: Array<[number, number, number, number, number]>) => parts.flatMap(([count, ...colour]) => Array.from({ length: count }, () => colour).flat());
  assert.deepEqual(logoColours(pixels([80, 255, 70, 50, 255], [20, 255, 255, 255, 255])), { panel: "rgb(255 70 50)", darkTile: false });
  assert.deepEqual(logoColours(pixels([60, 10, 10, 10, 255], [40, 0, 0, 0, 0])), { panel: null, darkTile: false }, "a black logo has no colour of its own");
  assert.deepEqual(logoColours(pixels([30, 255, 255, 255, 255], [70, 0, 0, 0, 0])), { panel: null, darkTile: true });
  assert.deepEqual(logoColours([]), { panel: null, darkTile: false });
});
