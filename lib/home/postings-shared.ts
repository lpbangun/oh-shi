/** Client-safe types and helpers for the postings list (no server imports). */

import { SECTOR_TAXONOMY } from "../types";

export const FAMILY_LABELS = [
  "Engineering", "GTM", "Operations", "Product", "Data and research", "People operations", "Other",
] as const;

export type PostingRow = {
  id: string;
  title: string;
  company: string;
  domain: string;
  /** "Series B, 2021"; empty when the stage is unknown. */
  stage: string;
  location: string;
  /** "US", "Canada", "US + Canada", or null when the posting names neither. */
  country: string | null;
  family: string;
  /** Pay as the posting states it; empty when it states none. */
  pay: string;
  /** Lowest number of years that the posting asks for; null when it states none. */
  years?: number | null;
  firstSeenAt: string;
  companySlug: string;
  /** Date the employer posted the job; null when the board gives none. */
  postedAt: string | null;
  /** Set when the job is closed. */
  closedAt: string | null;
  /** The posting on the employer's own board. */
  sourceUrl: string;
  /** "Ashby", "Greenhouse"... */
  sourceName: string;
  /** Set on a job that does not fit everything that was asked: the reason. */
  whyClose?: string;
};

export type PostingsPage = {
  /** The database did not answer. An empty list must not read as "0 jobs". */
  failed?: boolean;
  /** How the search words were read, when more than plain words. */
  understood?: string | null;
  /** The same as separate parts, for example { name: "location", label: "in New York" }. */
  read?: Array<{ name: string; label: string }>;
  /** One sentence when no job fits; the rows are then the closest jobs and total is 0. */
  noMatch?: string | null;
  /** Jobs that fit but state no pay, so the pay filter hides them. */
  withoutPay?: number | null;
  /** Jobs that fit all else but are hidden because they state no pay or no years; null when nothing asks for that. */
  unstated?: number | null;
  rows: PostingRow[];
  total: number;
  page: number;
  limit: number;
  nextPage: number | null;
};

export const COUNTRY_OPTIONS = [
  ["", "Any"], ["us", "US"], ["ca", "Canada"], ["not_stated", "Country not stated"],
] as const;

/** The years the posting asks for, or "" when it states none. */
export function yearsNeeded(years: number | null | undefined) {
  if (typeof years !== "number" || !Number.isFinite(years) || years < 0) return "";
  if (years === 0) return "0 years is enough";
  return `${Math.floor(years)}+ years`;
}

/** The country names a place text already gives, without counting "Campus" as "US". */
const namesUS = (text: string) => /\b(?:united states(?: of america)?|u s a|u s|usa|us)\b/i.test(text.replace(/\./g, " "));
const namesCanada = (text: string) => /\b(?:canada|canadian)\b/i.test(text.replace(/\./g, " "));

/** The place line with the country added only when the place text does not already name it. */
export function placeLine(location: string | null | undefined, country: string | null | undefined) {
  const place = (location || "").trim();
  const mark = (country || "").trim();
  if (!mark) return place;
  const parts = mark === "US + Canada" ? ["US", "Canada"] : [mark];
  const named = (part: string) => (part === "US" ? namesUS(place) : part === "Canada" ? namesCanada(place) : false);
  if (parts.every(named)) return place;
  return place ? `${place}, ${mark}` : mark;
}

/** The words for the pay range, in thousands of dollars. */
export function payWords(minPay: string, maxPay: string, pay: boolean) {
  if (minPay && maxPay) return minPay === maxPay ? `$${minPay}K` : `$${minPay}K to $${maxPay}K`;
  if (minPay) return `$${minPay}K or more`;
  if (maxPay) return `Up to $${maxPay}K`;
  if (pay) return "States pay";
  return "Any";
}

/** "up to 4 years" becomes "Up to 4 years." */
export const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

/** "12 Dec" in Eastern time, matching how the site reports freshness. */
export function formatListed(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.valueOf())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return `${get("day")} ${get("month")}`;
}

/** Window boundary rounded down to the hour so responses stay cacheable. */
export function windowStartIso(days: number, now = new Date()) {
  const hour = 3_600_000;
  return new Date(Math.floor((now.valueOf() - days * 86_400_000) / hour) * hour).toISOString();
}

export const POSTED_OPTIONS = [
  ["", "Any"], ["1", "Last 24 hours"], ["3", "Last 3 days"], ["7", "Last 7 days"], ["14", "Last 14 days"], ["30", "Last 30 days"],
] as const;
export const STATUS_OPTIONS = [["", "Open jobs"], ["closed", "Closed jobs"], ["all", "Open and closed"]] as const;
export const SORT_OPTIONS = [
  ["best", "Best match"],
  ["posted", "Newest first"], ["posted_oldest", "Oldest first"], ["comp_high", "Highest pay"], ["comp_low", "Lowest pay"],
  ["company", "Company, A to Z"], ["title", "Job title, A to Z"], ["loc", "Place, A to Z"], ["listed", "New on OH SHI"], ["recent", "Last checked"],
] as const;
/** "listed_oldest" stays valid for old links. */
export type PostingsSort = (typeof SORT_OPTIONS)[number][0] | "listed_oldest";
export const isPostingsSort = (value: string): value is PostingsSort =>
  value === "listed_oldest" || SORT_OPTIONS.some(([id]) => id === value);

/** Most companies publish no industry, so "Other" mostly means "we do not know". */
export const sectorLabel = (sector: string) => (sector === "Other" ? "Not classified" : sector);

export const STAGE_OPTIONS = [
  ["", "Any"], ["Bootstrapped", "Bootstrapped"], ["early", "Early (Seed and Series A)"], ["Pre-seed", "Pre-seed"], ["Seed", "Seed"], ["Series A", "Series A"],
  ["Series B", "Series B"], ["Series C", "Series C"], ["Series D", "Series D"],
] as const;
export type PostingsQuery = {
  q: string; family: string; country: string; remote: boolean; pay: boolean; sort: PostingsSort; page: number;
  /** A place from lib/places.ts, or any text that the location must contain. */
  location?: string;
  /** Company slug. */
  company?: string;
  sector?: string;
  /** Posted by the employer in the last N days. */
  posted?: string;
  stage?: string;
  /** Lowest yearly pay in thousands, as text. */
  minPay?: string;
  /** Highest yearly pay in thousands, as text. */
  maxPay?: string;
  /** Years of experience that the reader has: "0" to "10", empty for any. See lib/my-years.ts. */
  myYears?: string;
  /** Also jobs that state no pay or no years, when a filter asks for them. */
  unstated?: boolean;
  status?: string;
  /** Open applications and role pools ("Create your own role"), which the normal list leaves out. */
  pitch?: boolean;
};
export type PostingsFilters = Required<Omit<PostingsQuery, "page">>;

export type CompanyOption = { slug: string; name: string; domain: string; open: number };
export type PostingsFacets = {
  places: Array<{ label: string; open: number }>;
  companies: CompanyOption[];
  sectors: Array<{ sector: string; open: number }>;
};

/** One or two words are a title or a place, and the rules read those well. A sentence can hold wishes that they miss. */
export const worthChecking = (q: string) => q.trim().split(/\s+/).length >= 3;

/** A search shows the best match first, a plain list the newest job. */
export const defaultSort = (q: string | undefined): PostingsSort => (q?.trim() ? "best" : "posted");

/** Reads the page address. Unknown values are dropped, not errors. Old ohshi.work names also work. */
export function readPostingsFilters(params: URLSearchParams): PostingsFilters {
  const get = (name: string) => params.get(name)?.trim() || "";
  const option = (options: ReadonlyArray<readonly [string, string]>, value: string) =>
    options.some(([id]) => id === value) ? value : "";
  const family = (get("family") || get("role_family")).toLowerCase();
  const sector = get("sector").toLowerCase();
  const sort = get("sort");
  const status = get("status").replace("verified_", "");
  const thousands = (name: string) => (/^[1-9]\d{1,2}$/.test(get(name)) ? get(name) : "");
  let minPay = thousands("min_pay"), maxPay = thousands("max_pay");
  if (minPay && maxPay && Number(minPay) > Number(maxPay)) [minPay, maxPay] = [maxPay, minPay];
  return {
    q: get("q").slice(0, 500),
    family: FAMILY_LABELS.find((label) => label.toLowerCase() === family) || "",
    location: get("location"),
    company: get("company"),
    sector: SECTOR_TAXONOMY.find((name) => name.toLowerCase() === sector) || "",
    country: option(COUNTRY_OPTIONS, get("country")),
    posted: option(POSTED_OPTIONS, get("posted")) || (get("new") === "1" ? "1" : ""),
    stage: STAGE_OPTIONS.find(([id]) => id.toLowerCase() === get("stage").toLowerCase())?.[0] || "",
    minPay,
    maxPay,
    myYears: /^(?:\d|10)$/.test(get("my_years")) ? get("my_years") : "",
    unstated: get("unstated") === "1",
    status: option(STATUS_OPTIONS, status),
    remote: get("remote") === "1",
    pay: get("pay") === "1",
    pitch: get("kind") === "pitch",
    // Without words there is nothing to match, so "best" means the newest.
    sort: isPostingsSort(sort) && (sort !== "best" || get("q")) ? sort : defaultSort(get("q")),
  };
}

/** The page address for a set of filters; default values are left out. */
export function postingsHref(filters: Partial<PostingsFilters>) {
  const p = new URLSearchParams();
  for (const name of ["q", "family", "location", "company", "sector", "country", "posted", "stage", "status"] as const) {
    const value = filters[name]?.trim();
    if (value) p.set(name, value);
  }
  if (filters.minPay) p.set("min_pay", filters.minPay);
  if (filters.maxPay) p.set("max_pay", filters.maxPay);
  if (filters.myYears) p.set("my_years", filters.myYears);
  if (filters.unstated) p.set("unstated", "1");
  if (filters.remote) p.set("remote", "1");
  if (filters.pay) p.set("pay", "1");
  if (filters.pitch) p.set("kind", "pitch");
  if (filters.sort && filters.sort !== defaultSort(filters.q)) p.set("sort", filters.sort);
  const qs = p.toString();
  return qs ? `/postings?${qs}` : "/postings";
}

export function postingsSearchParams(query: PostingsQuery, extra: Record<string, string> = {}) {
  const p = new URLSearchParams();
  if (query.q) p.set("q", query.q);
  if (query.family) p.set("role_family", query.family);
  if (query.country) p.set("country", query.country);
  if (query.minPay) p.set("min_pay", query.minPay);
  if (query.maxPay) p.set("max_pay", query.maxPay);
  if (query.myYears) p.set("my_years", query.myYears);
  if (query.unstated) p.set("unstated", "1");
  if (query.remote) p.set("remote", "1");
  if (query.pay) p.set("pay", "1");
  if (query.pitch) p.set("kind", "pitch");
  for (const name of ["location", "company", "sector", "posted", "stage", "status"] as const) {
    if (query[name]) p.set(name, query[name]);
  }
  p.set("sort", query.sort);
  p.set("page", String(query.page));
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p;
}

export type PostingsApiBody = {
  data: PostingRow[];
  understood?: string | null;
  read?: PostingsPage["read"];
  no_match?: string | null;
  without_pay?: number | null;
  unstated?: number | null;
  page: { number: number; limit: number; total: number; next_page: number | null };
};
