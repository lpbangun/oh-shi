import { registrableDomain } from "./domain-registry";

/** One row of a SPARQL JSON result. */
export type WikidataBinding = Record<string, { value: string } | undefined>;

export type WikidataStartup = { item: string; name: string; domain: string; inception: string; employees: number | null };

/** Hosts that are never a company's own site. */
const PLATFORM = /(?:^|\.)(?:linkedin\.com|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|github\.com|github\.io|medium\.com|substack\.com|wikipedia\.org|wikidata\.org|google\.com|sites\.google\.com|apple\.com|blogspot\.com|wordpress\.com|wixsite\.com|squarespace\.com|crunchbase\.com|angel\.co|ycombinator\.com|archive\.org)$/i;

/** Above this many employees a company is not a startup for OH SHI. */
export const MAX_EMPLOYEES = 2_000;

/**
 * Pure: Wikidata rows to one record per company domain. Drops rows without a
 * label or usable website, subsidiaries (they hire through the parent), and
 * companies that report more than MAX_EMPLOYEES staff.
 */
export function wikidataStartups(bindings: WikidataBinding[]) {
  const dropped = { no_label: 0, bad_website: 0, platform_site: 0, subsidiary: 0, large: 0, duplicate_domain: 0 };
  const byItem = new Map<string, { name: string; websites: Set<string>; inception: string; employees: number | null; parent: boolean }>();
  for (const row of bindings) {
    const item = row.item?.value;
    if (!item) continue;
    const entry = byItem.get(item) || { name: row.itemLabel?.value || "", websites: new Set<string>(), inception: (row.inception?.value || "").slice(0, 10), employees: null, parent: false };
    if (row.website?.value) entry.websites.add(row.website.value);
    const employees = Number(row.employees?.value);
    if (Number.isFinite(employees) && row.employees) entry.employees = Math.max(entry.employees ?? 0, employees);
    if (row.parent?.value) entry.parent = true;
    if (row.inception?.value && (!entry.inception || row.inception.value.slice(0, 10) < entry.inception)) entry.inception = row.inception.value.slice(0, 10);
    byItem.set(item, entry);
  }
  const companies: WikidataStartup[] = [];
  const seen = new Set<string>();
  for (const [item, entry] of byItem) {
    if (!entry.name || /^Q\d+$/.test(entry.name)) { dropped.no_label += 1; continue; }
    if (entry.parent) { dropped.subsidiary += 1; continue; }
    if (entry.employees !== null && entry.employees > MAX_EMPLOYEES) { dropped.large += 1; continue; }
    let domain = "";
    let platform = false;
    for (const website of entry.websites) {
      let host = "";
      try { host = new URL(website).hostname.toLowerCase(); } catch { continue; }
      if (PLATFORM.test(host)) { platform = true; continue; }
      domain = registrableDomain(host);
      if (domain) break;
    }
    if (!domain) { if (platform) dropped.platform_site += 1; else dropped.bad_website += 1; continue; }
    if (seen.has(domain)) { dropped.duplicate_domain += 1; continue; }
    seen.add(domain);
    companies.push({ item, name: entry.name.trim(), domain, inception: entry.inception, employees: entry.employees });
  }
  return { companies, dropped };
}
