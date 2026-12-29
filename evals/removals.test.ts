import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { answerRemoval, askRemoval, DELETE_AFTER_DAYS, finishRemovals, handleFrom, hiddenToday, HIDE_PER_DAY, KEEP_ANSWERED_DAYS, readRemovals, REMOVALS_SCHEMA, validateRemoval } from "../lib/people/removals";
import { expirePosts, persistPool, persistStatements, readPool, readStatements, type HiringStatement } from "../lib/people/store";
import { tidyPeople } from "../lib/people/tidy";

const now = new Date("2026-12-22T12:00:00.000Z");
const later = (days: number) => new Date(now.getTime() + days * 86_400_000 + 1000);
const statement = (id: string, handle: string, url = `https://x.com/${handle}/status/${id}`): HiringStatement => ({
  id, url, personName: "Ann Lee", personHandle: handle, personTitle: "CEO", companyName: "Northwind", companyDomain: "northwind.ai",
  roles: ["Head of Design"], unpostedRoles: [], contact: null, postedAt: "2026-12-21T10:00:00.000Z",
  boardStatus: "unknown", boardUrl: null, boardRoleCount: null, boardCheckedAt: null,
});
async function withDb(run: (db: D1Database) => Promise<void>) {
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: { DB: "removals" } });
  try { await run(await mf.getD1Database("DB") as unknown as D1Database); } finally { await mf.dispose(); }
}
const person = (link: string) => ({ kind: "person" as const, link, note: "" });

test("a link or an account name gives the person", () => {
  for (const [link, handle] of [
    ["@Ann", "ann"], ["https://x.com/Ann", "ann"], ["x.com/ann/status/123456?s=20", "ann"], ["https://mobile.twitter.com/ann", "ann"],
    ["https://www.linkedin.com/in/Ann-Lee-1/", "in/ann-lee-1"], ["https://ca.linkedin.com/in/ann-lee", "in/ann-lee"],
    ["https://www.linkedin.com/posts/ann-lee_hiring-activity-7541211460715257857-c_ui", "in/ann-lee"],
    ["https://x.com/i/status/123456", null], ["https://www.linkedin.com/feed/update/urn:li:activity:7541211460715257857", null],
    ["https://example.com/ann", null], ["Ann Lee", null], ["https://notx.com/ann", null],
  ] as const) assert.equal(handleFrom(link), handle, link);
});

test("a bad request is refused", () => {
  assert.equal(validateRemoval({ kind: "all", link: "@ann" }), "kind");
  assert.equal(validateRemoval({ kind: "person", link: " " }), "link");
  assert.equal(validateRemoval({ kind: "person", link: "x".repeat(301) }), "link");
  assert.equal(validateRemoval({ kind: "other", link: "/company/a", note: "x".repeat(1001) }), "note");
  assert.deepEqual(validateRemoval({ kind: "other", link: " /company/a " }), { kind: "other", link: "/company/a", note: "" });
});

test("a person is hidden at once, deleted after a week, and does not come back", () => withDb(async (db) => {
  assert.ok((await readFile("drizzle/0038_removal_requests.sql", "utf8")).includes(REMOVALS_SCHEMA));
  await persistPool(db, [{ handle: "ann", name: "Ann Lee", bio: "CEO" }]);
  await persistStatements(db, [statement("10001", "ann"), statement("10002", "bo")]);
  const shown = async () => (await readStatements(db, 14, now)).map((row) => row.id);
  assert.equal((await askRemoval(db, person("https://x.com/i/status/10001"), now))?.status, "hidden", "the post is known, so its author is known");
  assert.deepEqual(await shown(), ["10002"]);
  assert.deepEqual(await readPool(db), [], "the scan does not read this person");
  assert.equal(await finishRemovals(db, later(DELETE_AFTER_DAYS - 1)), 0);
  assert.equal(await finishRemovals(db, later(DELETE_AFTER_DAYS)), 1);
  await persistStatements(db, [statement("10003", "ann")]);
  assert.deepEqual(await shown(), ["10002"]);
  const kept = await Promise.all(["removal_requests", "people_pool", "hiring_statements"].map(async (table) => (await db.prepare(`SELECT * FROM ${table}`).all()).results));
  assert.ok(!/"ann"|10001/.test(JSON.stringify(kept)), "the request does not keep the name either");
}));

test("a request for another person can be undone", () => withDb(async (db) => {
  await persistPool(db, [{ handle: "ann", name: "Ann Lee", bio: "CEO" }]);
  await persistStatements(db, [statement("10001", "ann"), statement("10002", "in/bo-ray", "https://www.linkedin.com/feed/update/urn:li:activity:10002")]);
  const first = await askRemoval(db, person("@ann"), now);
  const second = await askRemoval(db, person("https://www.linkedin.com/in/bo-ray"), now);
  assert.equal((await readStatements(db, 14, now)).length, 0);
  assert.equal(await answerRemoval(db, first!.id, "refused", now), true);
  assert.equal(await answerRemoval(db, second!.id, "refused", now), true);
  assert.equal(await answerRemoval(db, first!.id, "refused", now), false, "an answered request does not wait");
  assert.equal((await readStatements(db, 14, now)).length, 2);
  assert.deepEqual(await readPool(db), [{ handle: "ann", name: "Ann Lee", bio: "CEO" }]);
  assert.equal(await finishRemovals(db, later(30)), 0);
}));

test("requests at the same time cannot pass the daily limit together", () => withDb(async (db) => {
  const answers = await Promise.all(Array.from({ length: HIDE_PER_DAY + 5 }, (_, index) => askRemoval(db, person(`@same${index}`), now)));
  assert.equal(answers.filter((item) => item?.status === "hidden").length, HIDE_PER_DAY);
  assert.equal(await hiddenToday(db, now), HIDE_PER_DAY);
  assert.equal(await hiddenToday(db, later(2)), 0);
}));

test("one robot cannot hide everybody, and other requests wait for a person", () => withDb(async (db) => {
  assert.equal((await askRemoval(db, { kind: "company", link: "/company/northwind", note: "Wrong round. Write to ann@northwind.example" }, now))?.status, "open");
  assert.equal((await askRemoval(db, person("Ann Lee"), now))?.status, "open", "a name alone hides nobody");
  for (let index = 0; index < HIDE_PER_DAY; index += 1) assert.equal((await askRemoval(db, person(`@user${index}`), now))?.status, "hidden");
  const over = await askRemoval(db, person("@one_more"), now);
  assert.equal(over?.status, "open");
  const wrong = (await readRemovals(db)).find((row) => row.handle === "user1")!;
  await answerRemoval(db, wrong.id, "refused", now);
  assert.equal((await askRemoval(db, person("@after_refusal"), now))?.status, "open", "the one that waited took the place");
  assert.equal((await askRemoval(db, person("@next_day"), later(1)))?.status, "hidden");

  const waiting = (await readRemovals(db)).filter((row) => row.status === "open");
  assert.equal(waiting.length, 4);
  const company = waiting.find((row) => row.kind === "company")!;
  await answerRemoval(db, company.id, "done", now);
  await finishRemovals(db, later(KEEP_ANSWERED_DAYS));
  const row = await db.prepare("SELECT link, note, status FROM removal_requests WHERE id = ?").bind(company.id).first();
  assert.deepEqual({ ...row }, { link: "", note: "", status: "done" });
}));

test("a person leaves the private list 6 months after the last hiring post", () => withDb(async (db) => {
  const start = "2026-12-22T12:00:00.000Z";
  await persistPool(db, [{ handle: "ann", name: "Ann Lee", bio: "" }, { handle: "bo", name: "Bo Ray", bio: "" }, { handle: "cy", name: "Cy Fox", bio: "" }], start);
  await askRemoval(db, person("@cy"), now);
  await persistStatements(db, [{ ...statement("10001", "ann"), postedAt: "2027-03-01T00:00:00.000Z" }]);
  await persistStatements(db, [{ ...statement("10002", "ann"), postedAt: "2026-12-23T00:00:00.000Z" }]);
  const after = async (day: string) => { await expirePosts(db, new Date(day)); return (await db.prepare("SELECT handle FROM people_pool ORDER BY handle").all<{ handle: string }>()).results.map((row) => row.handle); };
  assert.deepEqual(await after("2027-06-22T11:00:00Z"), ["ann", "bo", "cy"]);
  assert.deepEqual(await after("2027-06-22T13:00:00Z"), ["ann", "cy"], "an older post does not move the date back, and a hidden person stays hidden");
  assert.deepEqual(await after("2027-09-02T00:00:00Z"), ["cy"]);
}));

test("old personal data is deleted once a day, also when no post scan runs", () => withDb(async (db) => {
  await db.prepare("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  await persistStatements(db, [{ ...statement("10001", "ann"), postedAt: "2026-12-01T00:00:00.000Z" }]);
  assert.equal(await tidyPeople(db, now), true);
  assert.equal(await tidyPeople(db, now), false);
  assert.equal(await tidyPeople(db, later(1)), true);
  assert.deepEqual((await db.prepare("SELECT person_name, person_handle, url FROM hiring_statements").all()).results.map((row) => ({ ...row })), [{ person_name: "", person_handle: "", url: "" }]);
}));
