import Link from "next/link";
import { env } from "cloudflare:workers";
import { getCompanyList, type CompanyListRow } from "@/lib/home/company-list";
import { getOverviewStats } from "@/lib/home/overview-stats";
import { getNewPostings, type NewPostings } from "@/lib/home/new-postings";
import { CompaniesPager } from "./CompaniesPager";
import { NewJobsPager, type JobCard } from "./NewJobsPager";
import "./newjobs.css";

const MAX = 80;
const n = (value: number) => value.toLocaleString("en-US");

/** "4 h ago" inside a day, "2 d ago" after it. */
function ago(value: string, now: number) {
  const hours = Math.max(0, Math.floor((now - Date.parse(value)) / 3_600_000));
  return hours < 1 ? "just now" : hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}
/** The day in New York: a large number, and the words beside it. */
function dayOf(value: string, now: number) {
  const format = (time: number, options: Intl.DateTimeFormatOptions) => new Date(time).toLocaleDateString("en-GB", { timeZone: "America/New_York", ...options });
  const time = Date.parse(value), full: Intl.DateTimeFormatOptions = { dateStyle: "short" };
  const word = format(time, full) === format(now, full) ? "Today" : format(time, full) === format(now - 86_400_000, full) ? "Yesterday" : format(time, { weekday: "long" });
  return { number: format(time, { day: "numeric" }), month: format(time, { month: "long" }), word };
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
  const cards: JobCard[] = (data?.week ?? []).slice(0, MAX).map((group) => {
    const [lead, ...rest] = group.roles;
    return {
      slug: group.slug, company: group.company, domain: group.domain, stage: group.stage, id: lead.id, title: lead.title,
      place: place(lead.locations), pay: lead.pay, when: ago(lead.publishedAt, now), iso: lead.publishedAt, day: dayOf(lead.publishedAt, now), more: rest.length,
    };
  });
  return (
    <>
      <section className="nj" id="postings" aria-labelledby="nj-title">
        <header className="sec-head sec-jobs"><div className="a-wrap">
          <h2 className="a-h2" id="nj-title">{!data || data.days === 1 ? "New jobs today" : `New jobs in the last ${data.days} days`}</h2>
          {data?.roles ? <p>{n(data.companies)} companies posted {n(data.roles)} roles in the last {data.days === 1 ? "24 hours" : `${data.days} days`}. The next pages go back 7 days.</p> : null}
        </div></header>
        <div className="a-wrap">
          {cards.length ? <NewJobsPager cards={cards} /> : <p className="nj-empty">No company published a new role in the last 7 days. <Link className="a-link" href="/postings">See all open jobs</Link></p>}
        </div>
      </section>
      {companies.length ? (
        <section className="nj" id="companies" aria-labelledby="nj-companies">
          <header className="sec-head sec-companies"><div className="a-wrap">
            <h2 className="a-h2" id="nj-companies">Companies</h2>
            <p>{stats ? `${n(stats.companies)} companies have open roles. ` : ""}The ones with the most new roles this week come first.</p>
          </div></header>
          <div className="a-wrap"><CompaniesPager rows={companies} /></div>
        </section>
      ) : null}
    </>
  );
}
