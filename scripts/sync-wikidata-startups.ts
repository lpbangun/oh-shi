/**
 * Free general source of US/Canada startups for discovery: Wikidata (CC0).
 * YC and raises do not reach well-known startups that raised long ago
 * (Anduril, Notion, Cohere...). Wikidata lists many of them with an official
 * website. This script only sends registry evidence; normal discovery then
 * probes each domain and live-checks a board before anything is activated.
 *
 * Usage:
 *   npx tsx scripts/sync-wikidata-startups.ts --measure [N]   probe N random rows (default 80), no writes
 *   npx tsx scripts/sync-wikidata-startups.ts --dry-run       print counts and samples, no writes
 *   OH_SHI_BASE_URL=... OH_SHI_INGEST_TOKEN=... npx tsx scripts/sync-wikidata-startups.ts --import
 * Optional: WIKIDATA_FILE=<saved SPARQL JSON> to skip the query.
 */
import { readFile, writeFile } from "node:fs/promises";
import { probeAtsBySlug } from "../lib/ats-slug-probe";
import { pacedFetcher } from "../lib/radar/domain-resolve";
import { wikidataStartups, type WikidataBinding } from "../lib/wikidata-startups";

/** Company types queried one at a time: one query over all of them times out (HTTP 500). */
export const WIKIDATA_TYPES = ["Q4830453", "Q6881511", "Q783794", "Q1589009", "Q18388277", "Q1058914", "Q21980538", "Q7397"];

export function wikidataQuery(type: string, country: string) {
  return `SELECT ?item ?itemLabel ?website ?inception ?employees ?parent WHERE {
  ?item wdt:P31 wd:${type} ; wdt:P17 wd:${country} ; wdt:P856 ?website ; wdt:P571 ?inception .
  FILTER(?inception >= "2012-01-01T00:00:00Z"^^xsd:dateTime)
  FILTER NOT EXISTS { ?item wdt:P576 ?dissolved }
  FILTER NOT EXISTS { ?item wdt:P414 ?exchange }
  FILTER NOT EXISTS { ?item wdt:P249 ?ticker }
  FILTER NOT EXISTS { ?item wdt:P946 ?isin }
  OPTIONAL { ?item wdt:P1128 ?employees }
  OPTIONAL { ?item wdt:P749 ?parent }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
}

const USER_AGENT = "OH-SHI-discovery/1.0 (https://ohshi.lpbangun.workers.dev/how-it-works)";
const COHORT = "wikidata-startups";
const BATCH_SIZE = 500;

async function runQuery(query: string) {
  const url = new URL("https://query.wikidata.org/sparql");
  url.searchParams.set("query", query);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(url, {
      headers: { Accept: "application/sparql-results+json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(90_000),
    }).catch((error: Error) => ({ ok: false, status: error.name, json: async () => null }) as unknown as Response);
    if (response.ok) return ((await response.json()) as { results: { bindings: WikidataBinding[] } }).results.bindings;
    console.log(`  query HTTP ${response.status}, attempt ${attempt + 1}`);
    await new Promise((resolve) => setTimeout(resolve, 5_000 * (attempt + 1)));
  }
  return null;
}

async function loadBindings(): Promise<WikidataBinding[]> {
  const file = process.env.WIKIDATA_FILE?.trim();
  if (file) return JSON.parse(await readFile(file, "utf8")).results.bindings;
  const all: WikidataBinding[] = [];
  const failed: string[] = [];
  for (const country of ["Q30", "Q16"]) {
    for (const type of WIKIDATA_TYPES) {
      const rows = await runQuery(wikidataQuery(type, country));
      console.log(`type ${type} country ${country}: ${rows ? rows.length : "failed"}`);
      if (rows) all.push(...rows); else failed.push(`${type}/${country}`);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
  if (failed.length) console.log(`Queries that failed: ${failed.join(", ")}`);
  if (!all.length) throw new Error("Wikidata returned no rows.");
  // Saved so a second step can reuse the result without a second query.
  await writeFile("wikidata.json", JSON.stringify({ results: { bindings: all } }));
  return all;
}

const mode = process.argv[2] || "--dry-run";
const bindings = await loadBindings();
const { companies, dropped } = wikidataStartups(bindings);
console.log(`Wikidata rows ${bindings.length}; companies ${companies.length}; dropped ${JSON.stringify(dropped)}`);

if (mode === "--dry-run") {
  const wanted = (process.env.WIKIDATA_CHECK_NAMES || "").split(",").map((name) => name.trim()).filter(Boolean);
  for (const name of wanted) {
    const hits = companies.filter((company) => company.name.toLowerCase().includes(name.toLowerCase()));
    const raw = bindings.filter((row) => (row.itemLabel?.value || "").toLowerCase().includes(name.toLowerCase()));
    console.log(`check ${name}: ${hits.map((company) => `${company.name} -> ${company.domain}`).join("; ") || (raw.length ? `in query but dropped (${raw.length} rows)` : "not in query")}`);
  }
  for (const company of companies.slice(0, 15)) console.log(`  ${company.name} -> ${company.domain} (${company.inception}, ${company.item})`);
  process.exit(0);
}

if (mode === "--measure") {
  // Random sample, so the share is not biased to the first rows of the query.
  const size = Math.max(1, Number(process.argv[3]) || 80);
  const sample = [...companies].sort(() => Math.random() - 0.5).slice(0, size);
  const fetcher = pacedFetcher(fetch, { perHostMs: 1_200 });
  const results: Array<{ name: string; domain: string; board: string | null; confirmedBy: string | null; error?: string }> = [];
  for (const company of sample) {
    try {
      const match = await probeAtsBySlug(company.domain, company.name, { fetcher, maxRequests: 24 });
      results.push({ name: company.name, domain: company.domain, board: match?.careersUrl || null, confirmedBy: match?.confirmedBy || null });
    } catch (error) {
      results.push({ name: company.name, domain: company.domain, board: null, confirmedBy: null, error: (error as Error).message.slice(0, 80) });
    }
    const last = results[results.length - 1];
    console.log(`${last.board ? "BOARD" : "none "} ${company.name} (${company.domain}) ${last.board || last.error || ""}`);
  }
  const withBoard = results.filter((item) => item.board).length;
  console.log(`Measure: ${withBoard} of ${results.length} sampled companies have a public ATS board (${Math.round((withBoard / results.length) * 100)}%).`);
  console.log(`Projected boards in the full list: about ${Math.round((withBoard / results.length) * companies.length)}.`);
  await writeFile("wikidata-measure.json", JSON.stringify(results, null, 2));
  process.exit(0);
}

if (mode !== "--import") throw new Error(`Unknown mode ${mode}`);
const baseUrl = process.env.OH_SHI_BASE_URL?.trim();
const token = process.env.OH_SHI_INGEST_TOKEN?.trim();
if (!baseUrl || !token) throw new Error("OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN are required.");
const observedAt = new Date().toISOString();
const records = companies.map((company) => ({
  companyName: company.name.slice(0, 200),
  websiteUrl: `https://${company.domain}/`,
  sourceId: `wikidata:${company.item.split("/").pop()}`.slice(0, 200),
  sourceKind: "wikidata",
  sourceClassification: "wikidata_cc0_record",
  evidenceUrl: company.item.replace(/^http:/, "https:"),
  permissionStatus: "permitted",
  sourceTermsUrl: "https://www.wikidata.org/wiki/Wikidata:Licensing",
  observedAt,
  activityState: "unknown",
  reviewStatus: "pending",
}));
let accepted = 0;
let rejected = 0;
for (let index = 0; index < records.length; index += BATCH_SIZE) {
  const response = await fetch(new URL("/api/internal/discovery/domains", baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ cohort: COHORT, records: records.slice(index, index + BATCH_SIZE) }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = await response.text();
  if (response.status !== 202) throw new Error(`Import failed at ${index}: HTTP ${response.status}: ${body.slice(0, 300)}`);
  const receipt = JSON.parse(body).receipt || {};
  accepted += Number(receipt.accepted) || 0;
  rejected += Number(receipt.rejectedRecords) || 0;
  // Spread the writes so the import does not compete with site traffic.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
}
console.log(`Imported into cohort ${COHORT}: ${accepted} accepted, ${rejected} rejected, of ${records.length}.`);
