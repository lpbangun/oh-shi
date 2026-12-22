/**
 * One-time import: companies the first ohshi.work site tracked that the live
 * site does not have yet. Each goes into the domain registry with its own
 * public careers board as evidence; normal discovery then probes the domain
 * and live-checks the board before anything is activated.
 *
 * Usage: OH_SHI_BASE_URL=... OH_SHI_INGEST_TOKEN=... \
 *   npx tsx scripts/import-old-companies.ts <companies-missing.json> [--dry-run]
 * Input: [{ name, domain, careersUrl, openJobCount }] (from the old-site archive).
 */
import { readFile } from "node:fs/promises";

type OldCompany = { name?: string; domain?: string; careersUrl?: string; openJobCount?: number };

const [file, flag] = process.argv.slice(2);
if (!file) throw new Error("Pass the path of the missing-companies JSON file.");
const dryRun = flag === "--dry-run";
const baseUrl = process.env.OH_SHI_BASE_URL?.trim();
const token = process.env.OH_SHI_INGEST_TOKEN?.trim();
if (!dryRun && (!baseUrl || !token)) throw new Error("OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN are required.");

const COHORT = "ohshi-work-2026-12-16";
const OBSERVED_AT = "2026-12-16T00:00:00.000Z";
const DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/;

const rows = JSON.parse(await readFile(file, "utf8")) as OldCompany[];
const records = [];
const skipped: string[] = [];
for (const row of rows) {
  const name = (row.name || "").trim();
  const domain = (row.domain || "").trim().toLowerCase().replace(/^www\./, "");
  let careers: URL | null = null;
  try { careers = row.careersUrl ? new URL(row.careersUrl) : null; } catch { careers = null; }
  if (!name || !DOMAIN.test(domain) || !careers || careers.protocol !== "https:") {
    skipped.push(`${name || "?"} (${domain || "no domain"})`);
    continue;
  }
  records.push({
    companyName: name.slice(0, 200),
    websiteUrl: `https://${domain}/`,
    sourceId: `ohshi-work:${domain}`.slice(0, 200),
    sourceKind: "prior-site",
    sourceClassification: "prior_ohshi_work_record",
    evidenceUrl: careers.href,
    permissionStatus: "permitted",
    sourceTermsUrl: careers.href,
    observedAt: OBSERVED_AT,
    activityState: "unknown",
    reviewStatus: "pending",
  });
}

console.log(`${rows.length} companies read, ${records.length} records, ${skipped.length} skipped.`);
if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
if (dryRun) {
  for (const record of records.slice(0, 10)) console.log(`  ${record.companyName} -> ${record.websiteUrl} (${record.evidenceUrl})`);
  process.exit(0);
}

const response = await fetch(new URL("/api/internal/discovery/domains", baseUrl), {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  body: JSON.stringify({ cohort: COHORT, records }),
  signal: AbortSignal.timeout(120_000),
});
const body = await response.text();
if (response.status !== 202) throw new Error(`Import failed: HTTP ${response.status}: ${body.slice(0, 400)}`);
const receipt = JSON.parse(body).receipt || {};
console.log(`Imported into cohort ${COHORT}: ${receipt.accepted ?? "?"} accepted, ${receipt.rejectedRecords ?? 0} rejected.`);
