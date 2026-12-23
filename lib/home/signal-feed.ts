/** One list for the ticker: postings, people who say they are hiring, and raises. */
import { formatAmount } from "../raises-view";
import type { NewPostingGroup } from "./new-postings-pick";
import { etDayWord } from "./overview-stats";
import type { BandRaise } from "./raises-band";
import type { SignalCompany } from "./signal-cards";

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
