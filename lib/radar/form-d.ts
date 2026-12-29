/**
 * SEC Form D: the free, legally required notice most US venture rounds file
 * within 15 days of the first sale. It names the issuer, state, industry group,
 * amount sold and date, but not a website or round label, so raises from here
 * carry an inferred round and go through name-to-domain resolution.
 *
 * SEC asks automated clients to send a User-Agent with contact details and to
 * stay under 10 requests a second. Supply it with SEC_USER_AGENT.
 */
import { roundFromAmount, type RaiseRecord } from "./raises";

export type FormDIndexEntry = { companyName: string; cik: string; filedOn: string; path: string; formType: string };

/** Parse EDGAR's fixed-width daily form index (form.YYYYMMDD.idx). */
export function parseDailyFormIndex(text: string): FormDIndexEntry[] {
  const entries: FormDIndexEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^(D|D\/A)\s{2,}(.+?)\s{2,}(\d{1,10})\s{2,}(\d{8}|\d{4}-\d{2}-\d{2})\s{2,}(edgar\/data\/\S+)\s*$/);
    if (!match) continue;
    const date = match[4].includes("-") ? match[4] : `${match[4].slice(0, 4)}-${match[4].slice(4, 6)}-${match[4].slice(6, 8)}`;
    entries.push({ formType: match[1], companyName: match[2].trim(), cik: match[3], filedOn: date, path: match[5] });
  }
  return entries;
}

/** edgar/data/1234/0001234-26-000001.txt → primary_doc.xml URL. */
export function primaryDocUrl(entry: FormDIndexEntry) {
  const match = entry.path.match(/edgar\/data\/(\d+)\/(\d{10}-\d{2}-\d{6})\.txt$/);
  if (!match) return null;
  return `https://www.sec.gov/Archives/edgar/data/${match[1]}/${match[2].replaceAll("-", "")}/primary_doc.xml`;
}

/**
 * EDGAR full-text search (efts.sec.gov) lists Form D filings for a date range
 * as JSON. Used when the daily index files are refused.
 */
export function parseEftsFormD(payload: unknown): { entries: FormDIndexEntry[]; total: number } {
  const hits = (payload as { hits?: { hits?: unknown[]; total?: { value?: number } } })?.hits;
  const entries: FormDIndexEntry[] = [];
  const seen = new Set<string>();
  for (const hit of (hits?.hits || []) as Array<{ _id?: string; _source?: Record<string, unknown> }>) {
    const source = hit._source || {};
    const form = String(source.form || source.root_form || "");
    const accession = String(source.adsh || String(hit._id || "").split(":")[0] || "");
    const cik = String(((source.ciks as string[] | undefined) || [])[0] || "").replace(/^0+/, "");
    if (!/^D(\/A)?$/.test(form) || !/^\d{10}-\d{2}-\d{6}$/.test(accession) || !cik || seen.has(accession)) continue;
    seen.add(accession);
    const name = String(((source.display_names as string[] | undefined) || [])[0] || "").replace(/\s*\(CIK \d+\)\s*$/, "").replace(/\s*\([A-Z0-9, -]+\)\s*$/, "").trim();
    entries.push({ formType: form, companyName: name, cik, filedOn: String(source.file_date || ""), path: `edgar/data/${cik}/${accession}.txt` });
  }
  return { entries, total: Number(hits?.total?.value) || entries.length };
}

export function eftsFormDUrl(startDate: string, endDate: string, from = 0) {
  return `https://efts.sec.gov/LATEST/search-index?forms=D&dateRange=custom&startdt=${startDate}&enddt=${endDate}&from=${from}`;
}

function tag(xml: string, name: string) {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"));
  return match ? match[1].replace(/<[^<>]+>/g, "").trim() : "";
}

const TECH_INDUSTRIES = new Set([
  "other technology", "computers", "telecommunications", "biotechnology",
  "pharmaceuticals", "other health care", "health insurance", "hospitals and physicians",
  "energy conservation", "environmental services", "other energy", "manufacturing",
  "business services", "retailing", "other", "agriculture", "airlines and airports",
  "lodging and conventions", "tourism and travel services", "insurance", "investing",
]);

const EXCLUDED_INDUSTRIES = /pooled investment fund|reit|real estate|commercial banking|other banking|construction|residential|oil and gas|coal mining|electric utilities|restaurants/i;

/** Venture-backed startups file as corporations; these names are funds, SPVs, property or vineyard vehicles. */
const NOT_A_STARTUP_NAME = /\b(llc|l\.?l\.?c|l\.?p|lp|lllp|fund|funds|holdings?|estate|vines?|winery|vineyards?|land|properties|realty|capital|partners|spv|investors?|series of|trust|ventures? \d+|a series)\b/i;

/** Cheap name-only screen, applied before fetching each filing. */
export function likelyStartupName(name: string) {
  return Boolean(name) && !NOT_A_STARTUP_NAME.test(name);
}

const CA_PROVINCES = new Set(["A0", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "B0", "Z4"]);

export type FormDFiling = {
  companyName: string;
  state: string;
  industryGroup: string;
  entityType: string;
  yearOfInc: number | null;
  isEquity: boolean;
  isAmendment: boolean;
  totalAmountSold: number | null;
  totalOfferingAmount: number | null;
  dateOfFirstSale: string | null;
};

export function parseFormD(xml: string): FormDFiling {
  const number = (value: string) => {
    const digits = value.replace(/[^0-9.]/g, "");
    const parsed = Number(digits);
    return digits && Number.isFinite(parsed) ? parsed : null;
  };
  const issuer = xml.match(/<primaryIssuer>([\s\S]*?)<\/primaryIssuer>/i)?.[1] || xml;
  const nestedValue = (source: string, name: string) =>
    tag(source.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"))?.[1] || "", "value");
  const firstSale = nestedValue(xml, "dateOfFirstSale");
  return {
    companyName: tag(issuer, "entityName"),
    state: tag(issuer, "stateOrCountry"),
    industryGroup: tag(xml, "industryGroupType"),
    entityType: tag(issuer, "entityType"),
    yearOfInc: number(nestedValue(issuer, "yearOfInc")),
    isEquity: /<isEquityType>\s*true\s*<\/isEquityType>/i.test(xml),
    isAmendment: /<isAmendment>\s*true\s*<\/isAmendment>/i.test(xml) || /<submissionType>\s*D\/A/i.test(xml),
    totalAmountSold: number(tag(xml, "totalAmountSold")),
    totalOfferingAmount: number(tag(xml, "totalOfferingAmount")),
    dateOfFirstSale: /^\d{4}-\d{2}-\d{2}$/.test(firstSale) ? firstSale : null,
  };
}

/**
 * Keep likely venture-backed operating startups: equity, not a fund or real
 * estate, incorporated in the last 15 years, at least $250K sold.
 */
export function formDToRaise(
  filing: FormDFiling,
  context: { filedOn: string; url: string; currentYear: number }
): RaiseRecord | null {
  if (!filing.companyName || filing.isAmendment || !filing.isEquity) return null;
  if (!likelyStartupName(filing.companyName)) return null;
  if (filing.entityType && !/corporation/i.test(filing.entityType)) return null;
  if (EXCLUDED_INDUSTRIES.test(filing.industryGroup)) return null;
  if (filing.industryGroup && !TECH_INDUSTRIES.has(filing.industryGroup.toLowerCase())) return null;
  if (filing.yearOfInc && context.currentYear - filing.yearOfInc > 15) return null;
  const sold = filing.totalAmountSold;
  if (!sold || sold < 250_000) return null;
  const state = filing.state.toUpperCase();
  const country = CA_PROVINCES.has(state) ? "CA" : /^[A-Z]{2}$/.test(state) ? "US" : "other";
  if (country === "other") return null; // US/Canada focus
  return {
    companyName: filing.companyName.replace(/\s+/g, " ").trim(),
    companyDomain: null,
    roundType: roundFromAmount(sold),
    roundInferred: true,
    amountUsd: Math.round(sold),
    announcedOn: context.filedOn,
    sourceKind: "form_d",
    sourceUrl: context.url,
    evidenceUrl: context.url,
    investors: [],
    industry: filing.industryGroup || null,
    region: state || null,
    country,
    confidence: 70,
  };
}
