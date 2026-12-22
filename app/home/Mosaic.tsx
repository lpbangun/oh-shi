import Link from "next/link";
import { env } from "cloudflare:workers";
import { formatEt, etDayWord, getOverviewStats, type OverviewStats } from "@/lib/home/overview-stats";
import { getRaisesBand } from "@/lib/home/raises-band";
import { formatAmount } from "@/lib/raises-view";
import { OverviewWeekly } from "./OverviewWeekly";
import { RollingStats } from "./RollingStats";
import { AgeSplit, FamilyBars, TopCompanies } from "./StatParts";
import "./stats.css";
import "./mosaic.css";

const n = (value: number) => value.toLocaleString("en-US");

/** Two figures that stay, and one place that shows four more in turn. */
export async function MosaicSection() {
  const [s, band] = await Promise.all([getOverviewStats(env.DB).catch((): OverviewStats | null => null), getRaisesBand(env.DB)]);
  if (!s || !s.open) return null;
  const checked = formatEt(s.checkedAt);
  const stats = [
    { key: "now", tab: "Open now", panel: <><h2>Open roles right now</h2><p className="mo-big">{n(s.open)}</p><p>{n(s.postedDay)} were posted in the last 24 hours. We read {n(s.sources)} company job boards{checked ? `, last ${etDayWord(s.checkedAt)} at ${checked} ET` : ""}.</p><Link href="/postings">Browse all roles</Link></> },
    { key: "family", tab: "Family", panel: <><h2>Roles by family</h2><FamilyBars s={s} /></> },
    { key: "age", tab: "90+ days", panel: <><h2>Listed for more than 90 days</h2><p className="mo-big">{s.over90Pct}%</p><AgeSplit s={s} /></> },
    ...(band?.fresh.count ? [{ key: "raised", tab: "Raised", panel: <><h2>Raised in the last 14 days</h2><p className="mo-big">{formatAmount(band.fresh.totalUsd)}</p><p>{n(band.fresh.count)} companies in the United States and Canada. New money often comes before new jobs.</p><Link href="/raises">See every raise</Link></> }] : []),
  ];
  return (
    <section className="mo" id="market" aria-label="The market in numbers">
      <div className="mo-week">
        <OverviewWeekly weeks={s.weeks.map((w) => ({ label: w.label, start: w.start, total: w.total, groups: w.groups }))}
          families={s.families.map((f) => ({ family: f.family, count: f.count, group: f.group }))} total={s.weeksTotal} since={s.weeksSince} />
      </div>
      <div className="mo-top"><h2>Who is hiring most</h2><TopCompanies s={s} /></div>
      <RollingStats stats={stats} />
    </section>
  );
}
