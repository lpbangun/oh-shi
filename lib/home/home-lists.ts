/**
 * The two long lists of the home page. The page carries only the rows that show first.
 * The rest (about 1,300 roles and 1,500 companies) comes from /home-lists/<name> when the
 * list comes near the screen, or at the first use of a filter.
 */
import { locationCountries, ROLE_FAMILIES } from "@/lib/job-normalization";
import { yearlyTop } from "@/lib/pay-range";
import { placesIn } from "@/lib/places";
import { SECTOR_TAXONOMY } from "@/lib/types";
import { stageOptions } from "./companies-table";
import type { CompanyListRow } from "./company-list";
import type { NewPostingGroup } from "./new-postings-pick";

export type JobRole = {
  id: string; title: string; place: string; pay: string; /** Top of the pay range for one year; null when the post states no pay. */ top: number | null;
  when: string; iso: string; day: { key: string; number: string; month: string; word: string }; family: string; remote: boolean; countries: string; cities: string[];
};
export type JobCompany = { slug: string; company: string; domain: string; stage: string; roles: JobRole[] };
/** What the page itself carries. A row has its newest role and the number of its other roles. */
export type FirstJobs = {
  rows: Array<{ company: Omit<JobCompany, "roles">; role: JobRole; more: number }>; total: number;
  days: Array<readonly [string, string]>; families: string[];
};
export type FirstCompanies = { rows: CompanyListRow[]; total: number; stages: string[]; sectors: string[] };

/** More rows than the tallest usual window shows at once. */
export const FIRST_JOBS = 24, FIRST_COMPANIES = 60;

/** "4 h ago" inside a day, "2 d ago" after it. */
function ago(value: string, now: number) {
  const hours = Math.max(0, Math.floor((now - Date.parse(value)) / 3_600_000));
  return hours < 1 ? "just now" : hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}
const newYork = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", ...options });
// Made once: a new one for each role took 150 ms of every view.
const FULL = newYork({ dateStyle: "short" }), NUMBER = newYork({ day: "numeric" }), MONTH = newYork({ month: "long" }), WEEKDAY = newYork({ weekday: "long" });
/** The day in New York: a large number, and the words beside it. */
function dayOf(value: string, now: number) {
  const time = Date.parse(value), key = FULL.format(time);
  const word = key === FULL.format(now) ? "Today" : key === FULL.format(now - 86_400_000) ? "Yesterday" : WEEKDAY.format(time);
  return { key, number: NUMBER.format(time), month: MONTH.format(time), word };
}
const place = (locations: string[]) => locations.length > 1 ? `${locations.length} locations` : (locations[0] || "").split(/;|\|/)[0].trim();

type Role = NewPostingGroup["roles"][number];
const jobRole = (role: Role, now: number): JobRole => ({
  id: role.id, title: role.title, place: place(role.locations), pay: role.pay, top: yearlyTop(role.pay), when: ago(role.publishedAt, now), iso: role.publishedAt, day: dayOf(role.publishedAt, now),
  family: role.family, remote: role.remote, countries: [...new Set(role.locations.flatMap((value) => [...locationCountries(value)]))].join(","), cities: [...new Set(role.locations.flatMap(placesIn))],
});
const present = <T extends string>(all: readonly T[], values: string[]) => { const known = new Set(values); return all.filter((name) => name !== "Other" && known.has(name)); };

/** Every company and role of the week. */
export const allJobs = (week: NewPostingGroup[], now: number): JobCompany[] =>
  week.map(({ slug, company, domain, stage, roles }) => ({ slug, company, domain, stage, roles: roles.map((role) => jobRole(role, now)) }));

/** The choices of the day menu, newest first, each with its number of roles. */
export function dayChoices(isos: string[], now: number): Array<readonly [string, string]> {
  const days = new Map<string, { day: JobRole["day"]; roles: number }>();
  for (const iso of [...isos].sort((a, b) => b.localeCompare(a))) {
    const day = dayOf(iso, now), known = days.get(day.key);
    if (known) known.roles += 1; else days.set(day.key, { day, roles: 1 });
  }
  return [...days.values()].map(({ day, roles }) => [day.key, `${day.word}, ${day.number} ${day.month} (${roles})`] as const);
}

export function firstJobs(week: NewPostingGroup[], now: number): FirstJobs {
  const roles = week.flatMap((group) => group.roles);
  return {
    rows: week.slice(0, FIRST_JOBS).map(({ slug, company, domain, stage, roles: [role, ...rest] }) => ({ company: { slug, company, domain, stage }, role: jobRole(role, now), more: rest.length })),
    total: week.length, days: dayChoices(roles.map((role) => role.publishedAt), now), families: present(ROLE_FAMILIES, roles.map((role) => role.family)),
  };
}

export const firstCompanies = (rows: CompanyListRow[]): FirstCompanies => ({
  rows: rows.slice(0, FIRST_COMPANIES), total: rows.length,
  stages: stageOptions(rows.map((row) => row.round)), sectors: present(SECTOR_TAXONOMY, rows.map((row) => row.sector)),
});
