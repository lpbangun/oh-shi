import type { Question } from "./decision-model";
import { postingPlainText } from "./pay-range";
import { normalizeSector, SECTOR_TAXONOMY, type SectorName } from "./types";

/**
 * Most companies publish no industry, so our rules leave them in "Other".
 * A decision model picks one of our fields from the company's own postings.
 * The choice is kept in its own table: it is an estimate, not the company's
 * word, and it never replaces a field that the rules or a source give.
 *
 * Test of 2026-12-26 on 60 companies: 59 answers were right, and about 1 in 3
 * was an honest "not clear".
 */
export const COMPANY_FIELDS_STEP = "company-fields";

/** drizzle/0036_company_fields.sql must contain exactly this statement. */
export const COMPANY_FIELDS_SCHEMA = `CREATE TABLE IF NOT EXISTS company_fields (
  company_id TEXT PRIMARY KEY NOT NULL,
  sector TEXT,
  probability REAL,
  model TEXT NOT NULL,
  decided_at TEXT NOT NULL
)`;

/** Short keys, because the model answers with the key. */
const FIELDS: Record<string, [SectorName, string]> = {
  H: ["Healthcare", "Healthcare: care, clinics, patients, health software"],
  B: ["Biotechnology & Life Sciences", "Biotechnology and life sciences"],
  A: ["Artificial Intelligence", "Artificial intelligence as the product itself: models or AI infrastructure"],
  D: ["Developer Tools", "Developer tools and cloud infrastructure"],
  S: ["Enterprise Software", "Enterprise software for business teams: sales, marketing, support, operations"],
  N: ["Science & Research", "Science and research"],
  C: ["Consumer", "Consumer product or app"],
  F: ["Financial Technology", "Financial technology, payments, lending, insurance, accounting"],
  E: ["Climate & Energy", "Climate and energy"],
  Y: ["Cybersecurity", "Cybersecurity"],
  L: ["Logistics & Mobility", "Logistics, transport and mobility"],
  M: ["Media & Entertainment", "Media, games and entertainment"],
  R: ["Hardware & Robotics", "Hardware, robotics, space and chips"],
  G: ["Government & Defense", "Government and defense"],
  P: ["Real Estate", "Real estate"],
  J: ["Human Resources", "Human resources and recruiting"],
  T: ["Legal Technology", "Legal technology"],
  K: ["Education Technology", "Education technology"],
  W: ["Food & Commerce", "Food and commerce"],
};

export const FIELD_QUESTION: Question = {
  type: "choice",
  instructions: "In which field is this company's own product? Use only the facts given. Choose not_clear if they do not say what the company makes.",
  criteria: {
    ...Object.fromEntries(Object.entries(FIELDS).map(([key, [, text]]) => [key, text])),
    U: "not_clear: the facts do not say what the company makes", O: "Another field",
  },
};
/** A choice that the model itself finds less likely than this stays "not clear". */
const SURE = 0.5;

export function chosenSector(choice: string | undefined, probability: number | undefined): SectorName | null {
  return choice && (probability ?? 0) >= SURE ? FIELDS[choice]?.[0] || null : null;
}

export type CompanyToRead = { id: string; name: string; domain: string; titles: string[]; text: string };
export type CompanyField = { companyId: string; sector: SectorName | null; probability: number | null; model: string; decidedAt: string };

/** Companies in "Other" with open jobs that no model has read yet. Saving a page takes it off this list, so there is no offset. */
export async function companiesWithoutField(db: D1Database, limit: number): Promise<CompanyToRead[]> {
  await db.prepare(COMPANY_FIELDS_SCHEMA).run();
  const { results } = await db.prepare(`SELECT c.id, c.name, c.domain,
      (SELECT json_group_array(title) FROM (SELECT title FROM jobs WHERE company_id = c.id AND status = 'verified_open' LIMIT 8)) AS titles,
      (SELECT substr(description, 1, 6000) FROM jobs WHERE company_id = c.id AND status = 'verified_open' AND length(description) > 200 LIMIT 1) AS text
    FROM companies c LEFT JOIN company_fields f ON f.company_id = c.id
    WHERE c.sector = 'Other' AND f.company_id IS NULL AND EXISTS (SELECT 1 FROM jobs WHERE company_id = c.id AND status = 'verified_open')
    ORDER BY c.id LIMIT ?`).bind(limit).all<{ id: string; name: string; domain: string; titles: string; text: string | null }>();
  return results.map((row) => ({ ...row, titles: JSON.parse(row.titles) as string[], text: postingPlainText(row.text || "").slice(0, 900) }));
}

export function validateCompanyField(record: unknown): CompanyField | string {
  const item = record as Partial<CompanyField> | null;
  if (typeof item?.companyId !== "string" || !item.companyId || item.companyId.length > 200) return "companyId";
  if (item.sector !== null && (item.sector === "Other" || !SECTOR_TAXONOMY.includes(item.sector as SectorName))) return "sector";
  if (item.probability !== null && !(typeof item.probability === "number" && item.probability >= 0 && item.probability <= 1)) return "probability";
  if (typeof item.model !== "string" || !item.model || item.model.length > 100) return "model";
  const time = Date.parse(String(item.decidedAt || ""));
  if (!Number.isFinite(time)) return "decidedAt";
  return { companyId: item.companyId, sector: item.sector as SectorName | null, probability: item.probability, model: item.model, decidedAt: new Date(time).toISOString() };
}

/** Stores the choice, and shows it only where the field is still "Other". */
export async function saveCompanyFields(db: D1Database, fields: CompanyField[]) {
  await db.prepare(COMPANY_FIELDS_SCHEMA).run();
  const statements = fields.flatMap((field) => [
    db.prepare(`INSERT INTO company_fields (company_id, sector, probability, model, decided_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(company_id) DO UPDATE SET sector = excluded.sector, probability = excluded.probability, model = excluded.model, decided_at = excluded.decided_at`)
      .bind(field.companyId, field.sector, field.probability, field.model, field.decidedAt),
    ...(field.sector ? [db.prepare("UPDATE companies SET sector = ? WHERE id = ? AND sector = 'Other'").bind(field.sector, field.companyId)] : []),
  ]);
  for (let index = 0; index < statements.length; index += 50) await db.batch(statements.slice(index, index + 50));
  return fields.length;
}

/** The field from the rules, or else the model's choice. Each place that writes `companies.sector` again uses this, or the choice is lost. */
export const sectorOrChoice = (industry: string, company: Parameters<typeof normalizeSector>[1], choice: string | null | undefined): SectorName => {
  const byRules = normalizeSector(industry, company);
  return byRules === "Other" && SECTOR_TAXONOMY.includes(choice as SectorName) ? choice as SectorName : byRules;
};

/** Null while the table is not there yet. */
export async function choiceFor(db: D1Database, companyId: string) {
  try {
    return (await db.prepare("SELECT sector FROM company_fields WHERE company_id = ?").bind(companyId).first<{ sector: string | null }>())?.sector ?? null;
  } catch (error) {
    if (/no such table/i.test(String((error as Error)?.message))) return null;
    throw error;
  }
}
