export type NewPostingRow = {
  id: string; title: string; location: string; pay: string; publishedAt: string;
  company: string; slug: string; domain: string; stage: string; family: string; remote: boolean;
};
export type NewPostingGroup = {
  company: string; slug: string; domain: string; stage: string;
  /** Every new posting of the company in the window, one per office. */
  count: number;
  /** Newest first; the same title in several offices is one entry. */
  roles: Array<{ id: string; title: string; locations: string[]; pay: string; publishedAt: string; family: string; remote: boolean }>;
};

/** Windows to try, in days: "today" stays today unless too few companies posted. */
export const NEW_WINDOWS = [1, 2, 3, 7] as const;
export const ENOUGH_COMPANIES = 8;

/**
 * One group per company, so one large employer never fills the list. Companies
 * that opened the most different roles come first, then the newest posting.
 */
export function groupByCompany(rows: NewPostingRow[]): NewPostingGroup[] {
  const groups = new Map<string, NewPostingGroup>();
  for (const row of [...rows].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id))) {
    let group = groups.get(row.slug);
    if (!group) groups.set(row.slug, group = { company: row.company, slug: row.slug, domain: row.domain, stage: row.stage, count: 0, roles: [] });
    group.count += 1;
    const same = group.roles.find((role) => role.title.toLowerCase() === row.title.toLowerCase());
    if (!same) group.roles.push({ id: row.id, title: row.title, locations: row.location ? [row.location] : [], pay: row.pay, publishedAt: row.publishedAt, family: row.family, remote: row.remote });
    else if (row.location && !same.locations.includes(row.location)) same.locations.push(row.location);
  }
  return [...groups.values()].sort((a, b) => b.roles.length - a.roles.length || b.roles[0].publishedAt.localeCompare(a.roles[0].publishedAt));
}

/** The shortest window with enough companies; the longest when none has enough. */
export function pickWindow(rows: NewPostingRow[], now: Date) {
  let picked: { days: number; rows: NewPostingRow[] } = { days: NEW_WINDOWS[0], rows: [] };
  for (const days of NEW_WINDOWS) {
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    picked = { days, rows: rows.filter((row) => row.publishedAt >= since) };
    if (new Set(picked.rows.map((row) => row.slug)).size >= ENOUGH_COMPANIES) break;
  }
  return picked;
}
