import type { ReactNode } from "react";
import Link from "@/app/components/SiteLink";
import { getBeforeYouApply } from "@/lib/home/before-you-apply";
import { getLongOpenData, longDate, shortDate } from "@/lib/home/long-open";
import { postingsHref } from "@/lib/home/postings-shared";
import { WINDOW_DAYS, type ManyPosts, type PutBack } from "@/lib/home/posted-again";
import { HeroLogo } from "./HeroLogo";
import "./before.css";

const n = (value: number) => value.toLocaleString("en-US");
const day = (iso: string) => shortDate(iso, false);
const month = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

function Row({ href, domain, company, name, sub, children }: { href: string; domain: string; company: string; name: string; sub: string; children?: ReactNode }) {
  return (
    <li>
      <Link href={href} className="by-row">
        <HeroLogo domain={domain} name={company} size={30} />
        <span className="by-name"><b title={name}>{name}</b><span>{sub}</span></span>
        {children ? <span className="by-value">{children}</span> : null}
      </Link>
    </li>
  );
}

/** One short date line. When the jobs came back on different days, only the last day. */
const putBack = (row: PutBack) => row.againFrom === row.againTo
  ? `All ${row.jobs} posted again on the same day, ${day(row.againTo)}`
  : `Posted again, most recently on ${day(row.againTo)}`;
function manyPosts(row: ManyPosts) {
  if (row.from === row.to) return `${row.company}. All ${row.count} posts on ${day(row.to)}`;
  return `${row.company}. ${row.topCount >= 3 ? `${row.topCount} of the ${row.count} posts on ${day(row.topDay)}` : `From ${day(row.from)} to ${day(row.to)}`}`;
}

/** Repeated posts first, then old jobs. Counts and dates only: no verdict on a job or a company. */
export async function BeforeYouApply() {
  const [long, data] = await Promise.all([
    getLongOpenData().catch((error) => { console.error("long open failed", error); return null; }),
    getBeforeYouApply().catch((error) => { console.error("before you apply failed", error); return null; }),
  ]);
  const again = data?.again.total ? data.again : null;
  const old = data?.old.total ? data.old : null;
  // The footer links here, also when there is nothing to show.
  if (!again && !long?.over365 && !old) return <div id="old-jobs" />;
  return (
    <section className="by" id="old-jobs" data-screen="What to look out for" aria-labelledby="by-title">
      <header className="sec-head sec-before"><div className="a-wrap">
        <h2 className="a-h2" id="by-title">What to look out for before you apply</h2>
        <p>Some companies post the same job again and again, or leave it up for years. There can be a good reason: they may need several people, the job is hard to fill, or their hiring software posted it again. Ask the company if the job is still open before you spend time on it.</p>
      </div></header>
      <div className="a-wrap">
        {again ? (
          <div className="by-card by-again">
            <h3><b>{n(again.total)}</b> open jobs were posted more than once in the last {WINDOW_DAYS} days</h3>
            <p className="by-key">Same company, same job title, same place. An earlier post counts even if the company took it down.</p>
            <div className="by-lists">
              {again.companies.length ? <div>
                <h4>Companies that reposted the most jobs</h4>
                <ol>{again.companies.map((row) => (
                  <Row key={row.slug} href={postingsHref({ company: row.slug })} domain={row.domain} company={row.company} name={row.company} sub={putBack(row)}><b>{n(row.jobs)}</b> jobs</Row>
                ))}</ol>
              </div> : null}
              {again.jobs.length ? <div>
                <h4>Jobs that were posted the most times</h4>
                <ol>{again.jobs.map((row) => (
                  <Row key={`${row.slug} ${row.title} ${row.place}`} href={postingsHref({ company: row.slug, sort: "title" })} domain={row.domain} company={row.company} name={row.title} sub={manyPosts(row)}><b>{n(row.count)}</b> times</Row>
                ))}</ol>
              </div> : null}
            </div>
          </div>
        ) : null}
        <div className="by-more">
          {long?.over365 ? (
            <div className="by-card">
              <h3><b>{n(long.over365)}</b> open jobs were first posted more than a year ago</h3>
              <ol>{long.concentration.map((row) => (
                <Row key={row.slug} href={postingsHref({ company: row.slug, sort: "posted_oldest" })} domain={row.domain} company={row.name} name={row.name} sub={`${n(row.over365)} of its ${n(row.open)} open jobs are more than a year old`} />
              ))}</ol>
            </div>
          ) : null}
          {old ? (
            <div className="by-card">
              <h3><b>{n(old.total)}</b> open jobs are older than the date they show</h3>
              <ol>{old.examples.map((job) => (
                <Row key={job.id} href={`/job/${job.id}`} domain={job.domain} company={job.company} name={`${job.title}, ${job.company}`} sub={`Shows the date ${day(job.shown)}, first posted in ${month(job.first)}`} />
              ))}</ol>
            </div>
          ) : null}
        </div>
        <p className="by-foot">{long ? `Checked on ${longDate(long.asOf)}. ` : ""}<Link href="/how-it-works#counts">How we count</Link> <Link href="/removal">Report a mistake</Link></p>
      </div>
    </section>
  );
}
