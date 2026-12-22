import type { HiringStatement } from "../people/store";

/** Statements from one company share one item. The order of the companies stays. */
export function byCompany(rows: HiringStatement[]) {
  const groups = new Map<string, HiringStatement[]>();
  for (const row of rows) groups.set(row.companyName.toLowerCase(), [...(groups.get(row.companyName.toLowerCase()) || []), row]);
  return [...groups.values()];
}

/**
 * One row per person and company, and at most two people per company. Unposted
 * roles come first, then named roles, then general statements, each newest
 * first: a named role helps a job seeker more than "we are hiring".
 */
export function pickStatements(rows: HiringStatement[]) {
  const rank = (row: HiringStatement) => (row.boardStatus === "unposted" ? 0 : row.roles.length ? 1 : 2);
  const sorted = [...rows].sort((a, b) => rank(a) - rank(b) || b.postedAt.localeCompare(a.postedAt));
  const people = new Set<string>();
  const companies = new Map<string, number>();
  return sorted.filter((row) => {
    const company = row.companyName.toLowerCase();
    const person = `${row.personHandle.toLowerCase()}|${company}`;
    if (people.has(person) || (companies.get(company) || 0) >= 2) return false;
    people.add(person);
    companies.set(company, (companies.get(company) || 0) + 1);
    return true;
  });
}
