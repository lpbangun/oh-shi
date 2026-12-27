import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import {
  choiceFor, chosenSector, companiesWithoutField, COMPANY_FIELDS_SCHEMA, FIELD_QUESTION, saveCompanyFields, sectorOrChoice, validateCompanyField, type CompanyField,
} from "../lib/company-fields";
import { SECTOR_TAXONOMY } from "../lib/types";

test("migration 0036 is the statement that the code uses", async () => {
  const plain = (sql: string) => sql.replace(/^--.*$/gm, "").replace(/[\s;]+/g, " ").trim();
  assert.equal(plain(await readFile("drizzle/0036_company_fields.sql", "utf8")), plain(COMPANY_FIELDS_SCHEMA));
});

test("each answer of the model is one of our fields, or stays unknown", () => {
  assert.equal(FIELD_QUESTION.type, "choice");
  const keys = FIELD_QUESTION.type === "choice" ? Object.keys(FIELD_QUESTION.criteria) : [];
  assert.deepEqual(keys.flatMap((key) => chosenSector(key, 1) || []).sort(), SECTOR_TAXONOMY.filter((name) => name !== "Other").sort());
  for (const [choice, probability] of [["U", 1], ["O", 1], ["H", 0.4], ["H", undefined], ["?", 1], [undefined, 1]] as const) {
    assert.equal(chosenSector(choice, probability), null);
  }
});

test("the rules win over the model, and the model wins over Other", () => {
  assert.equal(sectorOrChoice("Healthcare", {}, "Consumer"), "Healthcare");
  assert.equal(sectorOrChoice("Not published", {}, "Consumer"), "Consumer");
  assert.equal(sectorOrChoice("Not published", {}, null), "Other");
  assert.equal(sectorOrChoice("Not published", {}, "Nonsense"), "Other");
});

test("a company is read once, and only a company in Other changes", async (t) => {
  const miniflare = new Miniflare({
    modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "company-fields" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  assert.equal(await choiceFor(db, "a"), null, "no table yet");
  await db.batch([
    db.prepare("CREATE TABLE companies (id TEXT, name TEXT, domain TEXT, sector TEXT)"),
    db.prepare("CREATE TABLE jobs (company_id TEXT, title TEXT, status TEXT, description TEXT)"),
    ...["a", "b", "c"].map((id) => db.prepare("INSERT INTO companies VALUES (?1, ?1, ?1 || '.com', 'Other')").bind(id)),
    db.prepare("INSERT INTO companies VALUES ('d', 'd', 'd.com', 'Healthcare'), ('e', 'e', 'e.com', 'Other')"),
    ...["a", "b", "c", "d"].map((id) => db.prepare("INSERT INTO jobs VALUES (?, 'Nurse', 'verified_open', ?)").bind(id, `<p>${"We run clinics. ".repeat(80)}</p>`)),
  ]);
  const found = await companiesWithoutField(db, 10);
  assert.deepEqual(found.map(({ id }) => id), ["a", "b", "c"], "not the known one, not the one without open jobs");
  assert.deepEqual(found[0].titles, ["Nurse"]);
  assert.ok(found[0].text.startsWith("We run clinics.") && found[0].text.length <= 900);

  const field = (companyId: string, sector: string | null) =>
    validateCompanyField({ companyId, sector, probability: 0.9, model: "m", decidedAt: "2026-12-26T10:00:00Z" }) as CompanyField;
  await saveCompanyFields(db, [field("a", "Healthcare"), field("b", null), field("d", "Consumer")]);
  assert.deepEqual((await companiesWithoutField(db, 10)).map(({ id }) => id), ["c"], "“not clear” is not asked again");
  assert.deepEqual((await db.prepare("SELECT id, sector FROM companies ORDER BY id").all()).results.map((row) => row.sector), ["Healthcare", "Other", "Other", "Healthcare", "Other"]);
  assert.equal(await choiceFor(db, "a"), "Healthcare");
});

test("a bad record is refused with the name of the field", () => {
  const good = { companyId: "a", sector: null, probability: null, model: "m", decidedAt: "2026-12-26" };
  assert.equal(typeof validateCompanyField(good), "object");
  for (const [name, value] of [["companyId", ""], ["sector", "Other"], ["sector", "Magic"], ["probability", 2], ["model", ""], ["decidedAt", "x"]] as const) {
    assert.equal(validateCompanyField({ ...good, [name]: value }), name);
  }
});

test("each place that writes a company's sector again keeps the choice", async () => {
  for (const file of ["lib/refresh.ts", "lib/data.ts", "lib/discovery.ts"]) {
    const source = await readFile(file, "utf8");
    assert.match(source, /sectorOrChoice\(/, file);
    assert.doesNotMatch(source, /normalizeSector\(/, file);
  }
});
