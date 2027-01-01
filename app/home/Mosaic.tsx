import Link from "@/app/components/SiteLink";
import { env } from "cloudflare:workers";
import { dayMonth, formatEt, getOverviewStats, type OverviewStats } from "@/lib/home/overview-stats";
import { getNextByRound, type NextByRound } from "@/lib/home/next-by-round";
import { getRaisesBand } from "@/lib/home/raises-band";
import { formatAmount } from "@/lib/raises-view";
import { DayWord } from "./DayWord";
import { HeroLogo } from "./HeroLogo";
import { NextRoles } from "./NextRoles";
import { OverviewWeekly } from "./OverviewWeekly";
import { MosaicRoll } from "./MosaicRoll";
import { RollingStats } from "./RollingStats";
import { AgeSplit, AGE_NOTE, FamilyBars, TopCompanies } from "./StatParts";
import "./stats.css";
import "./mosaic.css";

const n = (value: number) => value.toLocaleString("en-US");

/** One screen of figures: dates, money, companies, and one place that shows three more in turn. */
export async function MosaicSection() {
  const [s, band, next] = await Promise.all([
    getOverviewStats(env.DB).catch((): OverviewStats | null => null),
    getRaisesBand(env.DB),
    getNextByRound(env.DB).catch((): NextByRound => null),
  ]);
  if (!s || !s.open) return null;
  const checked = formatEt(s.checkedAt);
  const fresh = band?.fresh;
  const stats = [
    { key: "now", tab: "Open now", panel: <><h2>Open roles right now</h2><p className="mo-big">{n(s.open)}</p><div className="ro-side"><p>We read {n(s.sources)} company job boards{checked && s.checkedAt ? <>, last <DayWord at={s.checkedAt} served={new Date().getTime()} on /> at {checked} ET</> : null}. Each role comes from the company itself.</p><Link href="/postings">Browse all roles</Link></div></> },
    { key: "family", tab: "Kind of work", panel: <><h2>Open roles by kind of work</h2><FamilyBars s={s} max={8} /></> },
    { key: "age", tab: "Over 90 days", panel: <><h2>Listed more than 90 days ago</h2><p className="mo-big">{s.over90Pct}%</p><div className="ro-side"><p>{AGE_NOTE}</p><AgeSplit s={s} /></div></> },
  ];
  return (
      <section className="mo" id="market" data-screen="Market" aria-label="The market in numbers">
        <div className="mo-week">
          <OverviewWeekly days={s.days} weeks={s.weeks}
            families={s.families.map((f) => ({ family: f.family, count: f.count, group: f.group }))} open={s.open} since={s.weeksSince} />
        </div>
        {next ? (
          <div className="mo-raised mo-next">
            <h2>Just raised. Likely to hire next.</h2>
            <NextRoles rounds={next.rounds} days={next.days} />
            <p className="mo-note">Guesses for the next 30 days, from each company&apos;s own job board. Types of role, not open jobs.</p>
            <Link className="mo-all" href="/raises">See every raise{fresh?.count ? `: ${n(fresh.count)} companies, ${formatAmount(fresh.totalUsd)} in 14 days` : ""}</Link>
          </div>
        ) : fresh?.count ? (
          <div className="mo-raised">
            <h2>Raised in the last 14 days</h2>
            <p className="mo-big">{formatAmount(fresh.totalUsd)}</p>
            <p className="mo-note">{n(fresh.count)} companies in the United States and Canada. New money often comes before new jobs.</p>
            <ul>{fresh.raises.slice(0, 3).map((raise) => (
              <li key={raise.id}><Link href={raise.slug ? `/company/${raise.slug}` : "/raises"}><HeroLogo domain={raise.domain || ""} name={raise.name} size={28} /><b>{raise.name}</b><span>{raise.roundLabel}, {dayMonth(raise.announcedOn)}</span><strong>{formatAmount(raise.amountUsd || 0)}</strong></Link></li>
            ))}</ul>
            <Link className="mo-all" href="/raises">See every raise</Link>
          </div>
        ) : null}
        <div className="mo-top"><h2>Who is hiring most</h2><TopCompanies s={s} max={6} /></div>
        <RollingStats stats={stats} />
        <MosaicRoll />
      </section>
  );
}
