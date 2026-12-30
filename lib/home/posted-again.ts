/**
 * The same job, posted more than once: same company, title, place and job board, but a new
 * posting id each time. Posts that are closed now count too. Counts and dates only: the
 * company can have several openings, so nothing here says that a job is not real.
 */
export const WINDOW_DAYS = 90;
/** A job needs this many posts to get its own row. */
export const POSTS_MIN = 3;
/** A company needs this many jobs that came back on a later day to get a row. */
const JOBS_MIN = 2;
const CANDIDATES = 30;

/** One job; `dates` holds the first date of each of its posts. */
export type PostGroup = { slug: string; company: string; domain: string; title: string; place: string; dates: string[] };
type Named = { slug: string; company: string; domain: string };
export type ManyPosts = Named & { title: string; place: string; count: number; from: string; to: string; topDay: string; topCount: number };
export type PutBack = Named & { jobs: number; firstFrom: string; firstTo: string; againFrom: string; againTo: string };
export type PostedAgain = { total: number; jobs: ManyPosts[]; companies: PutBack[] };

/**
 * SQL for the groups. The board is part of the key: a company that moves to other hiring
 * software gives every job a new id once, and that is not a repost. Only dates that the
 * board itself gives count, never the day when we first saw a job. Y Combinator rows are
 * copies of jobs, not posts by the company.
 */
export const postGroupsSql = (singleRole: string) => `SELECT c.slug, c.name AS company, c.domain, MIN(trim(p.title)) AS title, MIN(p.location) AS place, json_group_array(p.day) AS dates
  FROM (SELECT j.company_id, j.title, COALESCE(j.location, '') AS location, j.provider, j.source_id, j.external_id, j.status, date(j.published_at) AS day
    FROM jobs j WHERE j.published_at <> '' AND j.status IN ('verified_open', 'verified_closed') AND j.provider <> 'yc' AND ${singleRole}) p
  JOIN companies c ON c.id = p.company_id
  WHERE p.day BETWEEN date('now', '-${WINDOW_DAYS} days') AND date('now')
  GROUP BY p.company_id, p.provider, p.source_id, lower(trim(p.title)), lower(trim(p.location))
  HAVING COUNT(*) > 1 AND COUNT(DISTINCT p.external_id) = COUNT(*) AND SUM(p.status = 'verified_open') > 0`;

export function postedAgain(groups: PostGroup[]): PostedAgain {
  const jobs: ManyPosts[] = [];
  const back = new Map<string, PutBack>();
  for (const { dates, ...group } of groups) {
    if (dates.length < 2) continue;
    const days = [...dates].sort();
    const from = days[0], to = days[days.length - 1];
    const named = { slug: group.slug, company: group.company, domain: group.domain || "" };
    if (days.length >= POSTS_MIN) {
      const [topDay, topCount] = [...Map.groupBy(days, (day) => day)].map(([day, list]) => [day, list.length] as const).sort((a, b) => b[1] - a[1])[0];
      jobs.push({ ...named, title: group.title, place: group.place, count: days.length, from, to, topDay, topCount });
    }
    if (from === to) continue;
    const row = back.get(group.slug);
    if (row) {
      row.jobs += 1;
      if (from < row.firstFrom) row.firstFrom = from;
      if (from > row.firstTo) row.firstTo = from;
      if (to < row.againFrom) row.againFrom = to;
      if (to > row.againTo) row.againTo = to;
    } else back.set(group.slug, { ...named, jobs: 1, firstFrom: from, firstTo: from, againFrom: to, againTo: to });
  }
  return {
    total: groups.length,
    jobs: jobs.sort((a, b) => b.count - a.count || b.to.localeCompare(a.to) || a.slug.localeCompare(b.slug)).slice(0, CANDIDATES),
    companies: [...back.values()].filter((row) => row.jobs >= JOBS_MIN).sort((a, b) => b.jobs - a.jobs || b.againTo.localeCompare(a.againTo) || a.slug.localeCompare(b.slug)).slice(0, CANDIDATES),
  };
}
