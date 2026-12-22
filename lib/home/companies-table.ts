/** Rules for the /companies table. No server imports, so tests can run them. */
import { SECTOR_TAXONOMY } from "../types";
import { BOARD_MIN_ROLES, BOARD_SAME_DATE_SHARE } from "./listing-rules";

export type CompanyRow = {
  slug: string;
  name: string;
  domain: string;
  sector: string;
  /** Empty when no source states it. */
  stage: string;
  amountUsd: number | null;
  /** Day of the latest raise. */
  raisedOn: string | null;
  open: number;
  /** Open jobs that the company posted in the last 30 days; null when its dates are not usable. */
  fresh: number | null;
};

export const NEW_DAYS = 30;
export const COMPANIES_PAGE_SIZE = 50;

/** [id, column name, first direction] */
export const COMPANY_SORTS = [
  ["name", "Company", "asc"], ["sector", "Category", "asc"], ["stage", "Stage", "asc"], ["amount", "Latest raise", "desc"],
  ["raised", "Raise date", "desc"], ["open", "Open jobs", "desc"], ["fresh", "New in 30 days", "desc"],
] as const;
export type CompanySort = (typeof COMPANY_SORTS)[number][0];
export type SortDirection = "asc" | "desc";

const STAGE_ORDER = ["Accelerator", "Pre-seed", "Seed", "Early stage", "Series A", "Series B", "Series C", "Series D", "Series E",
  "Series F", "Series G", "Series H", "Growth"];

export type CompaniesQuery = {
  q: string; sector: string; stage: string; hiring: boolean; sort: CompanySort; dir: SortDirection; page: number;
};

export const firstDirection = (sort: CompanySort) => COMPANY_SORTS.find(([id]) => id === sort)![2];

export function readCompaniesQuery(params: URLSearchParams): CompaniesQuery {
  const get = (name: string) => params.get(name)?.trim() || "";
  const sort = COMPANY_SORTS.find(([id]) => id === get("sort"))?.[0] || "open";
  const dir = get("dir");
  return {
    q: get("q").slice(0, 80),
    sector: SECTOR_TAXONOMY.find((name) => name.toLowerCase() === get("sector").toLowerCase()) || "",
    stage: get("stage"),
    hiring: get("hiring") === "1",
    sort,
    dir: dir === "asc" || dir === "desc" ? dir : firstDirection(sort),
    page: Math.max(1, Math.floor(Number(get("page"))) || 1),
  };
}

export function companiesHref(query: Partial<CompaniesQuery>) {
  const p = new URLSearchParams();
  if (query.q) p.set("q", query.q);
  if (query.sector) p.set("sector", query.sector);
  if (query.stage) p.set("stage", query.stage);
  if (query.hiring) p.set("hiring", "1");
  const sort = query.sort || "open";
  if (sort !== "open") p.set("sort", sort);
  if (query.dir && query.dir !== firstDirection(sort)) p.set("dir", query.dir);
  if (query.page && query.page > 1) p.set("page", String(query.page));
  const qs = p.toString();
  return qs ? `/companies?${qs}` : "/companies";
}

/** "$400M+ Series D" -> 400000000; null when the label states no US dollar amount. */
export function amountFromLabel(label: string) {
  const match = /(?:^|\s)\$([\d.,]+)\s*([KMB])\b/i.exec(label);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(value) ? value * { K: 1e3, M: 1e6, B: 1e9 }[match[2].toUpperCase() as "K" | "M" | "B"] : null;
}

/**
 * Counts open jobs, and the ones posted in the last 30 days. Boards that stamp
 * most of their jobs with one date give no real posting dates, so those
 * companies get no "new" number (same rule as the long-open list).
 */
export function countJobs(days: ReadonlyArray<{ day: string | null; n: number }>, since: string) {
  const open = days.reduce((sum, row) => sum + row.n, 0);
  const dated = days.filter((row) => row.day);
  const largest = Math.max(0, ...dated.map((row) => row.n));
  if (open > 0 && (!dated.length || (open >= BOARD_MIN_ROLES && largest >= BOARD_SAME_DATE_SHARE * open))) return { open, fresh: null };
  return { open, fresh: dated.reduce((sum, row) => sum + (row.day! >= since ? row.n : 0), 0) };
}

const sortValue = (row: CompanyRow, sort: CompanySort): string | number | null => {
  switch (sort) {
    case "name": return row.name.toLowerCase();
    case "sector": return row.sector === "Other" ? null : row.sector;
    case "stage": return row.stage ? (STAGE_ORDER.indexOf(row.stage) + 1 || STAGE_ORDER.length + 1) : null;
    case "amount": return row.amountUsd;
    case "raised": return row.raisedOn;
    case "fresh": return row.fresh;
    default: return row.open;
  }
};

/** Filters and sorts. Rows without the value always come last, in both directions. */
export function selectCompanies(rows: CompanyRow[], query: CompaniesQuery) {
  const needle = query.q.toLowerCase();
  const sign = query.dir === "asc" ? 1 : -1;
  return rows
    .filter((row) => (!needle || row.name.toLowerCase().includes(needle) || row.domain.toLowerCase().includes(needle)) &&
      (!query.sector || row.sector === query.sector) &&
      (!query.stage || row.stage.toLowerCase() === query.stage.toLowerCase()) &&
      (!query.hiring || row.open > 0))
    .sort((a, b) => {
      const x = sortValue(a, query.sort);
      const y = sortValue(b, query.sort);
      if (x === null || y === null) {
        if (x !== y) return x === null ? 1 : -1;
      } else if (x !== y) return (x < y ? -1 : 1) * sign;
      return b.open - a.open || a.name.localeCompare(b.name);
    });
}

export function stageOptions(rows: CompanyRow[]) {
  const rank = (stage: string) => STAGE_ORDER.indexOf(stage) + 1 || STAGE_ORDER.length + 1;
  return [...new Set(rows.map((row) => row.stage).filter(Boolean))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
