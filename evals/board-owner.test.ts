import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { boardOwnedByOtherCompany } from "../lib/board-owner";

// rivet.dev (a YC company) once took ashby:rivet, which belongs to rivet.design.
test("discovery does not give a board that another company tracks to a same-name company", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "board-owner" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.prepare("CREATE TABLE companies (id TEXT PRIMARY KEY, domain TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE company_sources (id TEXT PRIMARY KEY, company_id TEXT NOT NULL)").run();
  await db.prepare("INSERT INTO companies VALUES ('c1', 'rivet.design')").run();
  await db.prepare("INSERT INTO company_sources VALUES ('ashby:rivet', 'c1')").run();

  assert.equal(await boardOwnedByOtherCompany(db, "rivet.dev", { provider: "ashby", boardId: "Rivet" }), "rivet.design");
  assert.equal(await boardOwnedByOtherCompany(db, "Rivet.Design", { provider: "ashby", boardId: "rivet" }), null);
  assert.equal(await boardOwnedByOtherCompany(db, "rivet.dev", { provider: "greenhouse", boardId: "rivet" }), null);
});
