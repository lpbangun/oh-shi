/** Client-safe types and helpers for the postings list (no server imports). */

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
  firstSeenAt: string;
};

export type PostingsPage = {
  rows: PostingRow[];
  total: number;
  page: number;
  limit: number;
  nextPage: number | null;
};

export const COUNTRY_OPTIONS = [
  ["", "All countries"], ["us", "US"], ["ca", "Canada"], ["not_stated", "Country not stated"],
] as const;

/** "12 Dec" in Eastern time, matching how the site reports freshness. */
export function formatListed(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.valueOf())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return `${get("day")} ${get("month")}`;
}

export function formatCheckedEt(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.valueOf())) return "";
  const date = formatListed(iso);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(d);
  return `${date}, ${time} ET`;
}

/** Window boundary rounded down to the hour so responses stay cacheable. */
export function windowStartIso(days: number, now = new Date()) {
  const hour = 3_600_000;
  return new Date(Math.floor((now.valueOf() - days * 86_400_000) / hour) * hour).toISOString();
}

export type PostingsQuery = { q: string; family: string; country: string; remote: boolean; pay: boolean; sort: "listed" | "listed_oldest"; page: number };

export function postingsSearchParams(query: PostingsQuery, extra: Record<string, string> = {}) {
  const p = new URLSearchParams();
  if (query.q) p.set("q", query.q);
  if (query.family) p.set("role_family", query.family);
  if (query.country) p.set("country", query.country);
  if (query.remote) p.set("remote", "1");
  if (query.pay) p.set("pay", "1");
  p.set("sort", query.sort);
  p.set("page", String(query.page));
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p;
}

export type PostingsApiBody = {
  data: PostingRow[];
  page: { number: number; limit: number; total: number; next_page: number | null };
};
