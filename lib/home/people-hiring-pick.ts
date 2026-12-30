import type { HiringStatement } from "../people/store";

/** Statements from one company share one item. The order of the companies stays. */
export function byCompany(rows: HiringStatement[]) {
  const groups = new Map<string, HiringStatement[]>();
  for (const row of rows) groups.set(row.companyName.toLowerCase(), [...(groups.get(row.companyName.toLowerCase()) || []), row]);
  return [...groups.values()];
}

/**
 * How useful the contact is: a person who can decide, asks for messages, works
 * at a small company, wrote lately and has few replies. It only chooses between
 * posts of one person or one company. We have no data on real answers, so the
 * site never shows it.
 */
export function contactValue(row: HiringStatement, now = new Date()) {
  const runsIt = row.poster === "founder" || row.poster === "manager" || (!row.poster && /\bfounder\b|\bceo\b/i.test(row.personTitle || ""));
  const asks = row.contact === "dm" || row.contact === "email" || row.contact === "comment";
  const days = Math.max(0, (now.getTime() - Date.parse(row.postedAt)) / 86_400_000);
  return (row.boardStatus === "unposted" ? 4 : 0) + (row.roles.length ? 3 : 0) + (runsIt ? 2 : 0) + (asks ? 2 : 0)
    - ((row.boardRoleCount || 0) >= 50 ? 2 : 0) - ((row.replies || 0) > 30 ? 1 : 0) - days / 4;
}

/** One row per person and company, and at most two people per company, the most useful contacts. The newest post comes first. */
export function pickStatements(rows: HiringStatement[], now = new Date()) {
  const sorted = [...rows].sort((a, b) => contactValue(b, now) - contactValue(a, now) || b.postedAt.localeCompare(a.postedAt));
  const people = new Set<string>();
  const companies = new Map<string, number>();
  return sorted.filter((row) => {
    const company = row.companyName.toLowerCase();
    const person = `${row.personHandle.toLowerCase()}|${company}`;
    if (people.has(person) || (companies.get(company) || 0) >= 2) return false;
    people.add(person);
    companies.set(company, (companies.get(company) || 0) + 1);
    return true;
  }).sort((a, b) => b.postedAt.localeCompare(a.postedAt));
}

/** The most posts that the site shows, so that the page stays light. Agents get posts from the same list. */
export const MAX_PEOPLE = 100;
export const shownStatements = (rows: HiringStatement[], now = new Date()) => pickStatements(rows, now).slice(0, MAX_PEOPLE);
