import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { forgetCopies, FRESH_MS, OLD_MS, savedCopy } from "../lib/home/saved-copy";

/** app_meta as a map: just the three statements that the saved copy uses. */
function fakeDatabase({ broken = false } = {}) {
  const rows = new Map<string, string>();
  let reads = 0;
  const db = {
    prepare: (sql: string) => ({ bind: (...args: Array<string | number>) => ({
      async first() { reads += 1; if (broken) throw new Error("no such table: app_meta"); const value = rows.get(String(args[0])); return value === undefined ? null : { value }; },
      async run() {
        if (broken) throw new Error("no such table: app_meta");
        const [key, value, before] = args, old = rows.get(String(key));
        if (sql.includes("CAST(") && old !== undefined && !(Number(old) < Number(before))) return { meta: { changes: 0 } };
        rows.set(String(key), String(value));
        return { meta: { changes: 1 } };
      },
    }) }),
  };
  return { db: db as unknown as D1Database, rows, reads: () => reads };
}

function setup(options?: { broken?: boolean }) {
  forgetCopies();
  const store = fakeDatabase(options), work: Array<Promise<unknown>> = [];
  let time = 1_000_000_000, loads = 0, next: () => Promise<number | null> = async () => loads;
  return {
    ...store,
    pass: (ms: number) => { time += ms; },
    answer: (value: () => Promise<number | null>) => { next = value; },
    loads: () => loads,
    get: () => savedCopy(store.db, "test", async () => { loads += 1; return next(); }, { later: (item) => { work.push(item); }, now: () => time }),
    settle: async () => { await Promise.all(work.splice(0)); },
  };
}

test("a fresh copy is used again, also by a new Worker", async () => {
  const s = setup();
  assert.equal(await s.get(), 1);
  assert.equal(await s.get(), 1);
  assert.equal(s.reads(), 1, "the second view does not touch the database");
  forgetCopies();
  assert.equal(await s.get(), 1);
  assert.equal(s.loads(), 1);
});

test("an older copy is shown at once, and one request renews it", async () => {
  const s = setup();
  await s.get();
  s.pass(FRESH_MS + 1);
  assert.deepEqual(await Promise.all([s.get(), s.get(), s.get()]), [1, 1, 1]);
  await s.settle();
  assert.equal(s.loads(), 2);
  assert.equal(await s.get(), 2);
});

test("a copy that is too old is made again before the page is sent", async () => {
  const s = setup();
  await s.get();
  s.pass(OLD_MS + 1);
  assert.equal(await s.get(), 2);
});

test("a failed or empty read never replaces the last good copy", async () => {
  const s = setup();
  await s.get();
  s.pass(OLD_MS + 1);
  s.answer(async () => { throw new Error("database is down"); });
  assert.equal(await s.get(), 1);
  s.answer(async () => null);
  assert.equal(await s.get(), 1);
  assert.equal(JSON.parse([...s.rows.values()][0]).value, 1);
});

test("without the table the page still gets its figures", async () => {
  const s = setup({ broken: true });
  assert.equal(await s.get(), 1);
  await assert.rejects(savedCopy(s.db, "other", async () => { throw new Error("no figures"); }, { later: () => {} }), /no figures/);
});

test("a figure that moves slowly can stay fresh for longer", async () => {
  forgetCopies();
  const { db } = fakeDatabase(), work: Array<Promise<unknown>> = [];
  let time = 1_000_000_000, loads = 0;
  const get = () => savedCopy(db, "slow", async () => ++loads, { later: (item) => { work.push(item); }, now: () => time, freshMs: 2 * 3_600_000 });
  await get();
  time += FRESH_MS * 2;
  await get(); await Promise.all(work);
  assert.equal(loads, 1);
  time += 2 * 3_600_000;
  await get(); await Promise.all(work);
  assert.equal(loads, 2);
});

test("the lookup indexes of a new database are the ones in the SQL file of the live one", () => {
  const code = readFileSync("lib/data.ts", "utf8");
  const file = readFileSync("drizzle/0041_lookup_indexes.sql", "utf8");
  const wanted = [...file.matchAll(/^CREATE INDEX.*(?=;)/gm)].map((match) => match[0]);
  assert.equal(wanted.length, 2);
  for (const sql of wanted) assert.ok(code.includes(`"${sql}"`), sql);
});
