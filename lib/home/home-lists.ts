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
import { dayKey } from "./when";
import type { CompanyListRow } from "./company-list";
import type { NewPostingGroup } from "./new-postings-pick";

export type JobRole = {
  id: string; title: string; place: string; pay: string; /** Top of the pay range for one year; null when the post states no pay. */ top: number | null;
  iso: string; day: { key: string; number: string; month: string; /** The day of the week. The browser writes "Today" and "Yesterday". */ word: string }; family: string; remote: boolean; countries: string; cities: string[];
};
export type JobCompany = { slug: string; company: string; domain: string; stage: string; roles: JobRole[] };
/** What the page itself carries. A row has its newest role and the number of its other roles. */
export type FirstJobs = {
  rows: Array<{ company: Omit<JobCompany, "roles">; role: JobRole; more: number }>; total: number;
  days: Array<{ day: JobRole["day"]; roles: number }>; families: string[]; /** The time on the server. */ served: number;
};
export type FirstCompanies = { rows: CompanyListRow[]; total: number; stages: string[]; sectors: string[] };

/** More rows than the tallest usual window shows at once. */
export const FIRST_JOBS = 24, FIRST_COMPANIES = 60;

const newYork = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", ...options });
// Made once: a new one for each role took 150 ms of every view.
const NUMBER = newYork({ day: "numeric" }), MONTH = newYork({ month: "long" }), WEEKDAY = newYork({ weekday: "long" });
/** The day in New York: a large number, and the words beside it. */
function dayOf(value: string) {
  const time = Date.parse(value);
  return { key: dayKey(time), number: NUMBER.format(time), month: MONTH.format(time), word: WEEKDAY.format(time) };
}
const place = (locations: string[]) => locations.length > 1 ? `${locations.length} locations` : (locations[0] || "").split(/;|\|/)[0].trim();

type Role = NewPostingGroup["roles"][number];
const jobRole = (role: Role): JobRole => ({
  id: role.id, title: role.title, place: place(role.locations), pay: role.pay, top: yearlyTop(role.pay), iso: role.publishedAt, day: dayOf(role.publishedAt),
  family: role.family, remote: role.remote, countries: [...new Set(role.locations.flatMap((value) => [...locationCountries(value)]))].join(","), cities: [...new Set(role.locations.flatMap(placesIn))],
});
const present = <T extends string>(all: readonly T[], values: string[]) => { const known = new Set(values); return all.filter((name) => name !== "Other" && known.has(name)); };

/** Every company and role of the week. */
export const allJobs = (week: NewPostingGroup[]): JobCompany[] =>
  week.map(({ slug, company, domain, stage, roles }) => ({ slug, company, domain, stage, roles: roles.map(jobRole) }));

/** The choices of the day menu, newest first, each with its number of roles. */
export function dayChoices(isos: string[]): FirstJobs["days"] {
  const days = new Map<string, { day: JobRole["day"]; roles: number }>();
  for (const iso of [...isos].sort((a, b) => b.localeCompare(a))) {
    const day = dayOf(iso), known = days.get(day.key);
    if (known) known.roles += 1; else days.set(day.key, { day, roles: 1 });
  }
  return [...days.values()];
}

export function firstJobs(week: NewPostingGroup[], now: number): FirstJobs {
  const roles = week.flatMap((group) => group.roles);
  return {
    rows: week.slice(0, FIRST_JOBS).map(({ slug, company, domain, stage, roles: [role, ...rest] }) => ({ company: { slug, company, domain, stage }, role: jobRole(role), more: rest.length })),
    total: week.length, days: dayChoices(roles.map((role) => role.publishedAt)), families: present(ROLE_FAMILIES, roles.map((role) => role.family)), served: now,
  };
}

export const firstCompanies = (rows: CompanyListRow[]): FirstCompanies => ({
  rows: rows.slice(0, FIRST_COMPANIES), total: rows.length,
  stages: stageOptions(rows.map((row) => row.round)), sectors: present(SECTOR_TAXONOMY, rows.map((row) => row.sector)),
});
