/** Shapes the people-hiring statements and the raises for the signals section and the ticker. */
import { formatAmount } from "../raises-view";
import type { HiringStatement } from "../people/store";
import type { NewPostingGroup } from "./new-postings-pick";
import { dayMonth, etDayWord } from "./overview-stats";
import { byCompany } from "./people-hiring-pick";
import type { BandRaise } from "./raises-band";
import { siteShot } from "./site-shots";

export type SignalCompany = {
  key: string; company: string; domain: string; shot: string | null; unposted: boolean;
  /** For an unposted company, only the roles that its job board does not show. */
  roles: string[];
  people: Array<{ id: string; name: string; title: string; url: string; date: string; iso: string; dm: boolean; handle: string; excerpt: string }>;
};

/** "Product" alone does not read as a job. */
const roleName = (role: string) => (/^(product|design|engineering|marketing|sales|content|operations|growth)$/i.test(role) ? `${role} role` : role);

export function signalCompanies(rows: HiringStatement[], unposted: boolean): SignalCompany[] {
  return byCompany(rows).map((group) => ({
    key: group[0].id, company: group[0].companyName, domain: group[0].companyDomain || "", shot: siteShot(group[0].companyDomain), unposted,
    roles: [...new Set(group.flatMap((row) => (unposted ? row.unpostedRoles : row.roles)))].map(roleName),
    people: group.map((row) => ({
      id: row.id, name: row.personName, title: row.personTitle || "", url: row.url, date: dayMonth(row.postedAt), iso: row.postedAt, dm: row.contact === "dm",
      handle: row.personHandle, excerpt: row.excerpt || "",
    })),
  }));
}

export type TickerItem = { key: string; kind: "job" | "people" | "raise"; company: string; domain: string; text: string; when: string; href: string };

const when = (value: string, now: Date) => etDayWord(value, now).replace(/^on /, "");
/** A date without a time must not move to the day before in US Eastern time. */
const noon = (day: string) => (day.length === 10 ? `${day}T17:00:00Z` : day);

/** Two postings, then one person, then one raise, each list newest first. */
export function tickerItems(jobs: NewPostingGroup[], signals: SignalCompany[], raises: BandRaise[], now: Date, max = 30): TickerItem[] {
  const a = [...jobs].sort((x, y) => y.roles[0].publishedAt.localeCompare(x.roles[0].publishedAt)).map((group): TickerItem => ({
    key: `j-${group.slug}`, kind: "job", company: group.company, domain: group.domain,
    text: group.roles.length === 1 ? `posted ${group.roles[0].title}` : `posted ${group.roles.length} new jobs`,
    when: when(group.roles[0].publishedAt, now), href: group.roles.length === 1 ? `/job/${group.roles[0].id}` : `/company/${group.slug}`,
  }));
  const b = signals.map((item): TickerItem => ({
    key: `p-${item.key}`, kind: "people", company: item.company, domain: item.domain,
    text: item.roles.length ? `looks for ${item.roles[0]}${item.unposted ? ", not on its job board" : ""}` : "says it is hiring",
    when: when(item.people[0].iso, now), href: item.people[0].url,
  }));
  const c = [...raises].sort((x, y) => y.announcedOn.localeCompare(x.announcedOn)).map((raise): TickerItem => ({
    key: `r-${raise.id}`, kind: "raise", company: raise.name, domain: raise.domain || "",
    text: `raised ${raise.amountUsd ? formatAmount(raise.amountUsd) : "a new round"}`,
    when: when(noon(raise.announcedOn), now), href: raise.slug ? `/company/${raise.slug}` : "/raises",
  }));
  const out: TickerItem[] = [];
  while (out.length < max && a.length + b.length + c.length) out.push(...a.splice(0, 2), ...b.splice(0, 1), ...c.splice(0, 1));
  return out.slice(0, max);
}
