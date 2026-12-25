import Link from "next/link";
import { env } from "cloudflare:workers";
import { getCompanyList, type CompanyListRow } from "@/lib/home/company-list";
import { stageOptions } from "@/lib/home/companies-table";
import { getOverviewStats } from "@/lib/home/overview-stats";
import { getNewPostings, type NewPostings } from "@/lib/home/new-postings";
import { locationCountries, ROLE_FAMILIES } from "@/lib/job-normalization";
import { yearlyTop } from "@/lib/pay-range";
import { placesIn } from "@/lib/places";
import { SECTOR_TAXONOMY } from "@/lib/types";
import { CompaniesPager } from "./CompaniesPager";
import { NewJobsPager, type JobCompany } from "./NewJobsPager";
import "./newjobs.css";

const n = (value: number) => value.toLocaleString("en-US");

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

/** New jobs first, one row for each company. Then the company list. */
export async function JobsAndCompanies() {
  const [data, companies, stats] = await Promise.all([
    getNewPostings(env.DB).catch((error): NewPostings | null => { console.error("new postings failed", error); return null; }),
    getCompanyList(env.DB).catch((error): CompanyListRow[] => { console.error("company list failed", error); return []; }),
    getOverviewStats(env.DB).catch(() => null),
  ]);
  const now = new Date().getTime();
  const rows: JobCompany[] = (data?.week ?? []).map((group) => ({
    slug: group.slug, company: group.company, domain: group.domain, stage: group.stage,
    roles: group.roles.map((role) => ({
      id: role.id, title: role.title, place: place(role.locations), pay: role.pay, top: yearlyTop(role.pay), when: ago(role.publishedAt, now), iso: role.publishedAt, day: dayOf(role.publishedAt, now),
      family: role.family, remote: role.remote, countries: [...new Set(role.locations.flatMap((value) => [...locationCountries(value)]))].join(","), cities: [...new Set(role.locations.flatMap(placesIn))],
    })),
  }));
  const present = <T extends string>(all: readonly T[], values: string[]) => all.filter((name) => name !== "Other" && values.includes(name));
  return (
    <>
      <section className="nj" id="postings" data-screen="New jobs" aria-labelledby="nj-title">
        <header className="sec-head sec-jobs"><div className="a-wrap">
          <h2 className="a-h2" id="nj-title">{!data || data.days === 1 ? "New jobs today" : `New jobs in the last ${data.days} days`}</h2>
          {data?.roles ? <p>{n(data.companies)} companies posted {n(data.roles)} roles in the last {data.days === 1 ? "24 hours" : `${data.days} days`}. Pick a day to go back 7 days.</p> : null}
        </div></header>
        <div className="a-wrap">
          {rows.length ? <NewJobsPager open={stats?.open ?? 0} companies={rows} families={present(ROLE_FAMILIES, rows.flatMap((row) => row.roles.map((role) => role.family)))} /> : <p className="nj-empty">No company published a new role in the last 7 days. <Link className="a-link" href="/postings">See all open jobs</Link></p>}
        </div>
      </section>
      {companies.length ? (
        <section className="nj" id="companies" data-screen="Companies" aria-labelledby="nj-companies">
          <header className="sec-head sec-companies"><div className="a-wrap">
            <h2 className="a-h2" id="nj-companies">Companies</h2>
            <p>{stats ? `${n(stats.companies)} companies have open roles. ` : ""}Pick an industry or a stage.</p>
          </div></header>
          <div className="a-wrap"><CompaniesPager rows={companies} stages={stageOptions(companies.map((row) => row.round))} sectors={present(SECTOR_TAXONOMY, companies.map((row) => row.sector))} /></div>
        </section>
      ) : null}
    </>
  );
}
