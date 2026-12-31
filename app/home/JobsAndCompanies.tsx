import Link from "@/app/components/SiteLink";
import { env } from "cloudflare:workers";
import { getCompanyList, type CompanyListRow } from "@/lib/home/company-list";
import { firstCompanies, firstJobs } from "@/lib/home/home-lists";
import { getOverviewStats } from "@/lib/home/overview-stats";
import { getNewPostings, type NewPostings } from "@/lib/home/new-postings";
import { CompaniesPager } from "./CompaniesPager";
import { NewJobsPager } from "./NewJobsPager";
import "./newjobs.css";

const n = (value: number) => value.toLocaleString("en-US");

/** New jobs first, one row for each company. Then the company list. */
export async function JobsAndCompanies() {
  const [data, companies, stats] = await Promise.all([
    getNewPostings(env.DB).catch((error): NewPostings | null => { console.error("new postings failed", error); return null; }),
    getCompanyList(env.DB).catch((error): CompanyListRow[] => { console.error("company list failed", error); return []; }),
    getOverviewStats(env.DB).catch(() => null),
  ]);
  const jobs = firstJobs(data?.week ?? [], new Date().getTime());
  return (
    <>
      <section className="nj" id="postings" data-screen="New jobs" aria-labelledby="nj-title">
        <header className="sec-head sec-jobs"><div className="a-wrap">
          <h2 className="a-h2" id="nj-title"><Link className="sec-go" href="/postings">{!data || data.days === 1 ? "New jobs today" : `New jobs in the last ${data.days} days`}</Link></h2>
          {data?.roles ? <p><span className="t-wide">{n(data.companies)} companies posted {n(data.roles)} roles in the last {data.days === 1 ? "24 hours" : `${data.days} days`}. Pick a day to go back 7 days.</span><span className="t-phone">{n(data.roles)} roles from {n(data.companies)} companies in the last {data.days === 1 ? "24 hours" : `${data.days} days`}.</span></p> : null}
        </div></header>
        <div className="a-wrap">
          {jobs.total ? <NewJobsPager open={stats?.open ?? 0} first={jobs} /> : <p className="nj-empty">No company published a new role in the last 7 days. <Link className="a-link" href="/postings">See all open jobs</Link></p>}
        </div>
      </section>
      {companies.length ? (
        <section className="nj" id="companies" data-screen="Companies" aria-labelledby="nj-companies">
          <header className="sec-head sec-companies"><div className="a-wrap">
            <h2 className="a-h2" id="nj-companies"><Link className="sec-go" href="/companies">Companies</Link></h2>
            <p>{stats ? `${n(stats.companies)} companies have open roles. ` : ""}<span className="t-wide">Pick an industry or a stage.</span></p>
          </div></header>
          <div className="a-wrap"><CompaniesPager first={firstCompanies(companies)} /></div>
        </section>
      ) : null}
    </>
  );
}
