import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { addChecks, contextRaiseChecks, RAISE_CHECKS_SCHEMA, saveRaiseChecks, validateCheck, type RaiseCheck } from "../lib/radar/raise-checks";

test("migration 0034 is the statement that the code uses", async () => {
  const plain = (sql: string) => sql.replace(/^--.*$/gm, "").replace(/[\s;]+/g, " ").trim();
  assert.equal(plain(await readFile("drizzle/0034_raise_checks.sql", "utf8")), plain(RAISE_CHECKS_SCHEMA));
});

test("a check keeps its first time and its tries, and the public list separates not checked from no open jobs", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22", d1Databases: { DB: "raise-checks" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  const raises = [{ id: "a", company_domain: null }, { id: "b", company_domain: "live.example" }, { id: "c", company_domain: "new.example" }];
  assert.deepEqual((await addChecks(db, raises)).map((raise) => raise.check), [null, null, null], "no tables yet");
  assert.deepEqual(await contextRaiseChecks(db, 0, 10), []);

  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, domain TEXT, open_job_count INTEGER)"),
    db.prepare("CREATE TABLE company_sources (company_id TEXT, last_successful_at TEXT)"),
    db.prepare("INSERT INTO companies VALUES ('1','live.example',3)"),
    db.prepare("INSERT INTO company_sources VALUES ('1','2026-12-26T09:00:00Z')"),
  ]);
  const check = (over: Partial<RaiseCheck>) => validateCheck({ raiseId: "a", checkedAt: "2026-12-25T10:00:00Z", outcome: "no_website", ...over }) as RaiseCheck;
  await saveRaiseChecks(db, [check({}), check({ raiseId: "b", outcome: "open_jobs" })]);
  await saveRaiseChecks(db, [check({ checkedAt: "2026-12-26T10:00:00Z", outcome: "no_open_jobs", domain: "acme.example", websiteUrl: "https://acme.example/" })]);
  const [stored] = await contextRaiseChecks(db, 0, 10);
  assert.deepEqual([stored.firstCheckedAt, stored.checkedAt, stored.tries, stored.outcome], ["2026-12-25T10:00:00.000Z", "2026-12-26T10:00:00.000Z", 2, "no_open_jobs"]);
  assert.deepEqual((await addChecks(db, raises)).map((raise) => raise.check), [
    { checked_at: "2026-12-26T10:00:00.000Z", outcome: "no_open_jobs" },
    { checked_at: "2026-12-26T09:00:00Z", outcome: "open_jobs" },
    null,
  ]);
});

test("a bad check is refused with the name of the field", () => {
  assert.equal(validateCheck({ raiseId: "", checkedAt: "2026-12-25", outcome: "no_website" }), "raiseId");
  assert.equal(validateCheck({ raiseId: "a", checkedAt: "x", outcome: "no_website" }), "checkedAt");
  assert.equal(validateCheck({ raiseId: "a", checkedAt: "2026-12-25", outcome: "maybe" }), "outcome");
});
