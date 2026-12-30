/**
 * "What to Look Out For": four lists of open jobs, as plain counts and dates.
 *  - again: the same company, title, place and job board, posted two times or more in 90 days.
 *  - places: one role (same company, job board and title) open now with posts in 5 or more different places.
 *  - year: first posted more than a year ago.
 *  - older: the job shows a date at least 30 days after its first one.
 * Nothing here says that a job is not real, or why a company does it.
 *
 * What counts, in all four lists: a single role (no talent pool), a date that the job board
 * itself gives and that is under the age limit, a board that we read in the last two days
 * with the job in that read, and a board where the jobs do not all share one date.
 */
import { SHOWN_AS_NEW_MIN_DAYS } from "../listing-dates";
import { isSingleRole, singleRoleSql } from "../posting-kind";
import { dayText } from "./day-month";
import { BOARD_MIN_ROLES, BOARD_SAME_DATE_SHARE, MAX_AGE_DAYS } from "./listing-rules";

export const WINDOW_DAYS = 90;
export const PLACES_MIN = 5;
/** When a company changes this many old jobs on one day, hiring software did it. Those jobs do not count. */
export const SAME_DAY_AUTOMATIC = 5;
/** Examples that a block turns through, each from another company. */
const EXAMPLES = 8;

export const LISTS = ["again", "places", "year", "older"] as const;
export type ListName = (typeof LISTS)[number];
export type LookOutRow = { id: string; company: string; domain: string; title: string; place: string; note: string };
/** `days`: the posts of one job, by day. `part` of `whole`: open jobs of one company. `posts`: the posts of one role. */
export type Example = LookOutRow & { days?: Array<[day: string, posts: number]>; part?: number; whole?: number; shown?: string; first?: string; posts?: number };
export type LookOut = { /** The newest read of a job board. */ at: string; today: string; /** Open jobs on the boards that we could read and use. */ checked: number; /** Jobs that fit each rule, also at companies that we do not name. */ found: Record<ListName, number>; lists: Record<ListName, LookOutRow[]>; examples: Record<ListName, Example[]> };

type Named = { slug: string; company: string; domain: string; title: string; place: string };
/** `posts`: [day, 1 when the post is open, job id]. */
export type AgainRow = Named & { posts: Array<[string, number, string]> };
/** `posts`: [day, place, job id]. */
export type PlacesRow = Named & { posts: Array<[day: string, place: string, id: string]> };
export type YearRow = Named & { id: string; first: string; open: number };
export type OlderRow = Named & { id: string; first: string; shown: string };

const RECENT_READ = "strftime('%Y-%m-%dT%H:%M', 'now', '-2 days')";
/** The jobs of one read can be some minutes apart. */
const IN_LAST_READ = "julianday(b.read_at) - julianday(j.last_verified_at) <= 0.05";
const BOARDS = `boards AS (
  SELECT provider, source_id, MAX(read_at) AS read_at FROM (
    SELECT provider, source_id, COUNT(*) AS jobs, MAX(last_verified_at) AS read_at
    FROM jobs WHERE status = 'verified_open' GROUP BY provider, source_id, date(published_at))
  GROUP BY provider, source_id
  HAVING MAX(read_at) >= ${RECENT_READ} AND NOT (SUM(jobs) >= ${BOARD_MIN_ROLES} AND MAX(jobs) >= ${BOARD_SAME_DATE_SHARE} * SUM(jobs)))`;
// Y Combinator rows are copies of jobs, not posts by the company.
const LIVE = `live AS (
  SELECT j.id, j.company_id, j.title, COALESCE(j.location, '') AS place, date(j.published_at) AS first, date(j.source_updated_at) AS shown,
    COUNT(*) OVER (PARTITION BY j.company_id) AS open
  FROM jobs j JOIN boards b ON b.provider = j.provider AND b.source_id = j.source_id
  WHERE j.status = 'verified_open' AND j.provider <> 'yc' AND ${IN_LAST_READ} AND ${singleRoleSql("j")}
    AND date(j.published_at) BETWEEN date('now', '-${MAX_AGE_DAYS} days') AND date('now'))`;
const NAMED = "c.slug, c.name AS company, c.domain";

export const CHECKED_SQL = `WITH ${BOARDS}, ${LIVE} SELECT COUNT(*) AS checked FROM live`;
export const READ_SQL = "SELECT MAX(last_verified_at) AS at, date('now') AS today FROM jobs WHERE status = 'verified_open'";
/** The board is part of the key: a company that moves to other hiring software gives every job a new id once. One open post that is not in the last read takes the whole job out. */
export const AGAIN_SQL = `WITH ${BOARDS}
  SELECT ${NAMED}, trim(MAX(j.title)) AS title, COALESCE(MAX(j.location), '') AS place,
    json_group_array(json_array(date(j.published_at), j.status = 'verified_open', j.id)) AS posts
  FROM jobs j JOIN boards b ON b.provider = j.provider AND b.source_id = j.source_id JOIN companies c ON c.id = j.company_id
  WHERE j.status IN ('verified_open', 'verified_closed') AND j.provider <> 'yc' AND ${singleRoleSql("j")}
    AND date(j.published_at) BETWEEN date('now', '-${WINDOW_DAYS} days') AND date('now')
  GROUP BY j.company_id, j.provider, j.source_id, lower(trim(j.title)), lower(trim(COALESCE(j.location, '')))
  HAVING COUNT(*) > 1 AND COUNT(DISTINCT j.external_id) = COUNT(*) AND SUM(j.status = 'verified_open') > 0
    AND SUM(j.status = 'verified_open' AND NOT ${IN_LAST_READ}) = 0`;
export const PLACES_SQL = `WITH ${BOARDS}
  SELECT ${NAMED}, '' AS place, trim(MAX(j.title)) AS title,
    json_group_array(json_array(date(j.published_at), COALESCE(j.location, ''), j.id)) AS posts
  FROM jobs j JOIN boards b ON b.provider = j.provider AND b.source_id = j.source_id JOIN companies c ON c.id = j.company_id
  WHERE j.status = 'verified_open' AND j.provider <> 'yc' AND ${singleRoleSql("j")} AND ${IN_LAST_READ}
    AND date(j.published_at) BETWEEN date('now', '-${MAX_AGE_DAYS} days') AND date('now')
  GROUP BY j.company_id, j.provider, j.source_id, lower(trim(j.title))
  HAVING COUNT(DISTINCT NULLIF(lower(trim(COALESCE(j.location, ''))), '')) >= ${PLACES_MIN}`;
export const YEAR_SQL = `WITH ${BOARDS}, ${LIVE}
  SELECT ${NAMED}, l.id, l.title, l.place, l.first, l.open FROM live l JOIN companies c ON c.id = l.company_id WHERE l.first < date('now', '-365 days')`;
export const OLDER_SQL = `WITH ${BOARDS}, ${LIVE}
  SELECT slug, company, domain, id, title, place, first, shown FROM (
    SELECT ${NAMED}, l.id, l.title, l.place, l.first, l.shown, COUNT(*) OVER (PARTITION BY l.company_id, l.shown) AS same_day
    FROM live l JOIN companies c ON c.id = l.company_id
    WHERE l.shown <= date('now') AND julianday(l.shown) - julianday(l.first) >= ${SHOWN_AS_NEW_MIN_DAYS})
  WHERE same_day < ${SAME_DAY_AUTOMATIC}`;

const firstPlace = (place: string) => place.split(/;|\|/).map((part) => part.trim()).filter(Boolean).slice(0, 2).join("; ");
const base = (row: Named, id: string, note: string): LookOutRow => ({ id, company: row.company, domain: row.domain, title: row.title.trim(), place: firstPlace(row.place), note });

function againNote(days: Array<[string, number]>, posts: number) {
  if (days.length === 1) return `${posts === 2 ? "Both" : `All ${posts}`} posts on ${dayText(days[0][0])}`;
  if (days.length === 2 && posts === 2) return `2 posts, ${dayText(days[0][0])} and ${dayText(days[1][0])}`;
  const top = days.reduce((best, day) => (day[1] > best[1] ? day : best));
  return `${posts} posts on ${days.length} days, ${top[1] > posts / 2 && top[1] > 2 ? `${top[1]} of them on ${dayText(top[0])}` : `${dayText(days[0][0])} to ${dayText(days[days.length - 1][0])}`}`;
}

/** The first row of each company. */
const onePerCompany = <T extends { domain: string }>(rows: T[]) => {
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.domain) && seen.add(row.domain)).slice(0, EXAMPLES);
};
const newest = (key: (row: Example) => string) => (a: Example, b: Example) => key(b).localeCompare(key(a)) || a.company.localeCompare(b.company) || a.title.localeCompare(b.title);
const plain = ({ id, company, domain, title, place, note }: Example): LookOutRow => ({ id, company, domain, title, place, note });

/** `named`: the slugs of the companies that we may name. A job of another company is not listed and not counted. */
export function lookOut(input: { at: string; today: string; checked: number; again: AgainRow[]; places: PlacesRow[]; year: YearRow[]; older: OlderRow[]; named: Set<string> }): LookOut {
  // The title is read again here: a stored kind can come from older rules.
  const single = <T extends Named>(rows: T[]) => rows.filter((row) => isSingleRole(row.title));
  const fit = { again: single(input.again), places: single(input.places), year: single(input.year), older: single(input.older) };
  const counts = (row: Named) => input.named.has(row.slug);
  const last = (row: Example) => row.days?.at(-1)?.[0] ?? "";
  const again = fit.again.filter(counts).map((row): Example => {
    const posts = [...row.posts].sort((a, b) => a[0].localeCompare(b[0]));
    const days = [...Map.groupBy(posts, (post) => post[0])].map(([day, list]): [string, number] => [day, list.length]);
    return { ...base(row, posts.findLast((post) => post[1])?.[2] ?? posts[0][2], againNote(days, posts.length)), days };
  }).sort(newest(last));
  const places = fit.places.filter(counts).map((row): Example => {
    const posts = row.posts;
    const byPlace = new Map<string, string>();
    for (const [, rawPlace] of posts) {
      const place = rawPlace.trim();
      if (place && !byPlace.has(place.toLowerCase())) byPlace.set(place.toLowerCase(), place);
    }
    const names = [...byPlace.values()];
    const newestPost = posts.reduce((newestPost, post) => post[0] >= newestPost[0] ? post : newestPost);
    const place = names.length > 2 ? `${names.slice(0, 2).join("; ")} and ${names.length - 2} more` : names.join("; ");
    return { ...base(row, newestPost[2], `${posts.length} posts in ${names.length} places`), place, posts: posts.length, first: newestPost[0] };
  }).sort(newest((row) => row.first!));
  const parts = new Map<string, number>();
  for (const row of fit.year) parts.set(row.slug, (parts.get(row.slug) || 0) + 1);
  const year = fit.year.filter(counts)
    .map((row): Example => ({ ...base(row, row.id, `First posted ${dayText(row.first, true)}`), first: row.first, part: parts.get(row.slug), whole: row.open })).sort(newest((row) => row.first!));
  const older = fit.older.filter(counts)
    .map((row): Example => ({ ...base(row, row.id, `Shows ${dayText(row.shown, true)}, first posted ${dayText(row.first, true)}`), first: row.first, shown: row.shown })).sort(newest((row) => row.shown!));
  return {
    at: input.at, today: input.today, checked: input.checked,
    found: { again: fit.again.length, places: fit.places.length, year: fit.year.length, older: fit.older.length },
    lists: { again: again.map(plain), places: places.map(plain), year: year.map(plain), older: older.map(plain) },
    // One old job says little about a company, so a company needs three for a picture of its share.
    examples: { again: onePerCompany(again), places: onePerCompany(places), year: onePerCompany(year.filter((row) => row.part! >= 3)), older: onePerCompany(older) },
  };
}
