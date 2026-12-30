import type { ReactNode } from "react";
import Link from "@/app/components/SiteLink";
import { getOldAsNew } from "@/lib/home/before-you-apply";
import { getLongOpenData, longDate, shortDate, type ConcentrationRow } from "@/lib/home/long-open";
import { SAME_DAY_AUTOMATIC, type SameJob } from "@/lib/home/old-as-new";
import { postingsHref } from "@/lib/home/postings-shared";
import { HeroLogo } from "./HeroLogo";
import "./before.css";

const n = (value: number) => value.toLocaleString("en-US");
const AGES = [["Under 90 days", "var(--age-0)"], ["90 to 180", "var(--age-1)"], ["180 to 365", "var(--age-2)"], ["Over a year", "var(--age-3)"]] as const;

function Row({ href, logo, name, sub, bar, value, of }: { href: string; logo?: { domain: string; name: string }; name: string; sub?: string; bar: ReactNode; value: string; of: string }) {
  return (
    <li>
      <Link href={href} className={logo ? "by-row" : "by-row by-plain"}>
        {logo ? <HeroLogo domain={logo.domain} name={logo.name} size={30} /> : null}
        <span className="by-name"><b>{name}</b>{sub ? <span>{sub}</span> : null}</span>
        <span className="by-bar" aria-hidden="true">{bar}</span>
        <span className="by-value"><b>{value}</b> {of}</span>
      </Link>
    </li>
  );
}

const Ages = ({ row }: { row: ConcentrationRow }) =>
  [row.under90, row.d90to180, row.d180to365, row.over365].map((part, index) => part ? <i key={AGES[index][0]} style={{ flex: part, background: AGES[index][1] }} /> : null);
/** One part of a whole. */
const Part = ({ part, whole }: { part: number; whole: number }) => <><i style={{ flex: `${part / whole * 100} 1 0`, background: "var(--age-2)" }} /><i style={{ flex: `${Math.max(0, 1 - part / whole) * 100} 1 0`, background: "var(--age-0)" }} /></>;

function posted({ from, to }: SameJob) {
  if (from.slice(0, 10) === to.slice(0, 10)) return `all on ${shortDate(from, false)}`;
  return `dated ${shortDate(from, from.slice(0, 4) !== to.slice(0, 4))} to ${shortDate(to, false)}`;
}

/** Old roles and repeated posts in one place. Counts and dates only: no verdict on a job or a company. */
export async function BeforeYouApply() {
  const [long, old] = await Promise.all([
    getLongOpenData().catch((error) => { console.error("long open failed", error); return null; }),
    getOldAsNew().catch((error) => { console.error("old as new failed", error); return null; }),
  ]);
  // The footer links here, also when there is nothing to show.
  if (!long?.over365 && !old?.redated) return <div id="old-jobs" />;
  const topShare = Math.max(0.01, ...(long?.families ?? []).map((row) => row.over365 / row.open));
  return (
    <section className="by" id="old-jobs" data-screen="Before you apply" aria-labelledby="by-title">
      <header className="sec-head sec-before"><div className="a-wrap">
        <h2 className="a-h2" id="by-title">Before you apply</h2>
        <p>Some jobs stay listed for more than a year, or get a new date. The company may always hire for the role, have several openings, or find it hard to fill. Hiring software can also change a date by itself. Ask if the role is still open before you spend time on it.</p>
      </div></header>
      <div className="a-wrap">
        <fieldset className="by-tabs">
          <legend className="sr-only">Show the lists by</legend>
          <label><input type="radio" name="by" value="company" defaultChecked /><span>By company</span></label>
          <label><input type="radio" name="by" value="role" /><span>By role</span></label>
        </fieldset>
        <div className="by-cols">
          {long?.over365 ? (
            <div className="by-col">
              <h3><b>{n(long.over365)}</b> jobs were first listed more than a year ago</h3>
              <div className="by-company">
                <p className="by-key">{AGES.map(([label, colour]) => <span key={label}><i style={{ background: colour }} />{label}</span>)}</p>
                <ol>{long.concentration.map((row) => (
                  <Row key={row.slug} href={postingsHref({ company: row.slug, sort: "posted_oldest" })} logo={row} name={row.name} bar={<Ages row={row} />} value={n(row.over365)} of={`of ${n(row.open)}`} />
                ))}</ol>
              </div>
              <div className="by-role">
                <p className="by-key">Share of each job type that was listed more than a year ago</p>
                <ol>{long.families.map((row) => (
                  <Row key={row.family} href={postingsHref({ family: row.family, sort: "posted_oldest" })} name={row.family} bar={<Part part={row.over365 / row.open} whole={topShare} />} value={`${(row.over365 / row.open * 100).toFixed(1)}%`} of={`${n(row.over365)} of ${n(row.open)}`} />
                ))}</ol>
              </div>
            </div>
          ) : null}
          {old?.redated ? (
            <div className="by-col">
              <div className="by-company">
                <h3><b>{n(old.redated)}</b> jobs show a newer date, 30 days or more after the first one</h3>
                <p className="by-key">Open jobs with a newer date. We leave out days when a company changed {SAME_DAY_AUTOMATIC} or more.</p>
                <ol>{old.companies.map((row) => (
                  <Row key={row.slug} href={`/company/${row.slug}`} logo={{ domain: row.domain, name: row.company }} name={row.company} bar={<Part part={row.count} whole={row.open} />} value={n(row.count)} of={`of ${n(row.open)}`} />
                ))}</ol>
              </div>
              <div className="by-role by-posts">
                <h3><b>{n(old.repeated)}</b> job titles have two or more open posts for the same place</h3>
                <p className="by-key">The most posts first. It can be several openings.</p>
                <ol>{old.same.map((row) => (
                  <Row key={`${row.slug} ${row.title} ${row.place}`} href={postingsHref({ company: row.slug, sort: "title" })} logo={{ domain: row.domain, name: row.company }} name={row.title} sub={`${row.company}, ${posted(row)}`}
                    bar={Array.from({ length: Math.min(row.count, 12) }, (_, index) => <s key={index} />)} value={n(row.count)} of="open" />
                ))}</ol>
              </div>
            </div>
          ) : null}
        </div>
        <p className="by-foot">{long ? `As of ${longDate(long.asOf)}. ` : ""}We name a company only when its own web address is in its job posts. <Link href="/how-it-works#counts">How we count</Link> <Link href="/removal">Report a mistake</Link></p>
      </div>
    </section>
  );
}
