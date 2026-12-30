/**
 * The same job, posted more than once: same company, title, place and job board, but a new
 * posting id each time. Posts that are closed now count too. Counts and dates only: the
 * company can have several openings, so nothing here says that a job is not real.
 */
import { RECENT_READ } from "./own-board";

export const WINDOW_DAYS = 90;
/** A job needs this many posts to get its own row. */
export const POSTS_MIN = 3;
/** A company needs this many jobs that came back on a later day to get a row. */
const JOBS_MIN = 2;
const CANDIDATES = 30;

/** One job; `dates` holds the first date of each of its posts. */
export type PostGroup = { slug: string; company: string; domain: string; title: string; place: string; dates: string[] };
type Named = { slug: string; company: string; domain: string };
export type ManyPosts = Named & { title: string; place: string; count: number; days: number; from: string; to: string; topDay: string; topCount: number };
export type PutBack = Named & { jobs: number; /** Different days on which a job came back, and the last of them. */ days: number; last: string };
export type PostedAgain = { total: number; jobs: ManyPosts[]; companies: PutBack[] };

/**
 * SQL for the groups. The board is part of the key: a company that moves to other hiring
 * software gives every job a new id once, and that is not a repost. Only dates that the
 * board itself gives count, never the day when we first saw a job. Y Combinator rows are
 * copies of jobs, not posts by the company.
 * Every open post must be in the last read of its board, and that read must be recent. If
 * not, a post can be gone already, and we leave the job out.
 */
export const postGroupsSql = (singleRole: string) => `WITH boards AS (
    SELECT provider, source_id, MAX(last_verified_at) AS read_at FROM jobs WHERE status = 'verified_open' GROUP BY provider, source_id
  )
  SELECT c.slug, c.name AS company, c.domain, MIN(trim(p.title)) AS title, MIN(p.location) AS place, json_group_array(p.day) AS dates
  FROM (SELECT j.company_id, j.title, COALESCE(j.location, '') AS location, j.provider, j.source_id, j.external_id, j.status, j.last_verified_at AS checked, date(j.published_at) AS day
    FROM jobs j WHERE j.published_at <> '' AND j.status IN ('verified_open', 'verified_closed') AND j.provider <> 'yc' AND ${singleRole}) p
  JOIN companies c ON c.id = p.company_id
  JOIN boards b ON b.provider = p.provider AND b.source_id = p.source_id AND b.read_at >= ${RECENT_READ}
  WHERE p.day BETWEEN date('now', '-${WINDOW_DAYS} days') AND date('now')
  GROUP BY p.company_id, p.provider, p.source_id, lower(trim(p.title)), lower(trim(p.location))
  HAVING COUNT(*) > 1 AND COUNT(DISTINCT p.external_id) = COUNT(*) AND SUM(p.status = 'verified_open') > 0
    AND SUM(p.status = 'verified_open' AND julianday(b.read_at) - julianday(p.checked) > 0.05) = 0`;

export function postedAgain(groups: PostGroup[]): PostedAgain {
  const jobs: ManyPosts[] = [];
  const back = new Map<string, Named & { jobs: number; days: Set<string> }>();
  for (const { dates, ...group } of groups) {
    if (dates.length < 2) continue;
    const days = [...dates].sort();
    const from = days[0], to = days[days.length - 1];
    const named = { slug: group.slug, company: group.company, domain: group.domain || "" };
    if (days.length >= POSTS_MIN) {
      const byDay = [...Map.groupBy(days, (day) => day)];
      const [topDay, topCount] = byDay.map(([day, list]) => [day, list.length] as const).sort((a, b) => b[1] - a[1])[0];
      jobs.push({ ...named, title: group.title, place: group.place, count: days.length, days: byDay.length, from, to, topDay, topCount });
    }
    if (from === to) continue;
    const row = back.get(group.slug) ?? { ...named, jobs: 0, days: new Set<string>() };
    row.jobs += 1;
    for (const day of days) if (day > from) row.days.add(day);
    back.set(group.slug, row);
  }
  // Posts on many days come first. All on one day is often hiring software, so that comes last.
  return {
    total: groups.length,
    jobs: jobs.sort((a, b) => b.days - a.days || b.count - a.count || b.to.localeCompare(a.to) || a.slug.localeCompare(b.slug)).slice(0, CANDIDATES),
    companies: [...back.values()].filter((row) => row.jobs >= JOBS_MIN)
      .map(({ days, ...row }): PutBack => ({ ...row, days: days.size, last: [...days].sort().at(-1)! }))
      .sort((a, b) => b.days - a.days || b.jobs - a.jobs || b.last.localeCompare(a.last) || a.slug.localeCompare(b.slug)).slice(0, CANDIDATES),
  };
}
