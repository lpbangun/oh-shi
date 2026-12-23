import Link from "next/link";
import { env } from "cloudflare:workers";
import { formatEt, etDayWord, getOverviewStats, type OverviewStats } from "@/lib/home/overview-stats";
import { OverviewWeekly } from "./OverviewWeekly";
import { AgeSplit, FamilyBars, TopCompanies } from "./StatParts";
import type { Look } from "@/lib/look";
import "./stats.css";

const n = (value: number) => value.toLocaleString("en-US");

/** The market figures on clear panels, over the picture of the look. */
export async function BoardStats({ look }: { look: Look }) {
  const s = await getOverviewStats(env.DB).catch((): OverviewStats | null => null);
  if (!s || !s.open) return null;
  const checked = formatEt(s.checkedAt);
  return (
    <section className={`bs bs-${look}`} id="market" aria-label="The market in numbers"><div className="a-wrap bs-grid">
      <div className="bs-open">
        <h2>Open roles right now</h2>
        <p className="bs-big">{n(s.open)}</p>
        <p>{n(s.postedDay)} were posted in the last 24 hours. We read {n(s.sources)} company job boards{checked ? `, last ${etDayWord(s.checkedAt)} at ${checked} ET` : ""}.</p>
        <Link className="a-btn" href="/postings">Browse all roles</Link>
      </div>
      <div className="bs-week">
        <OverviewWeekly days={s.days} weeks={s.weeks}
          families={s.families.map((f) => ({ family: f.family, count: f.count, group: f.group }))} open={s.open} since={s.weeksSince} />
      </div>
      <div className="bs-top"><h2>Who is hiring most</h2><TopCompanies s={s} /></div>
      <div className="bs-family"><h2>Roles by family</h2><FamilyBars s={s} /></div>
      <div className="bs-age"><h2>{s.over90Pct}% are listed for more than 90 days</h2><AgeSplit s={s} /></div>
    </div></section>
  );
}
