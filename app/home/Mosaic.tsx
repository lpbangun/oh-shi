import Link from "next/link";
import { env } from "cloudflare:workers";
import { formatEt, etDayWord, getOverviewStats, type OverviewStats } from "@/lib/home/overview-stats";
import { getRaisesBand } from "@/lib/home/raises-band";
import { formatAmount } from "@/lib/raises-view";
import { HeroLogo } from "./HeroLogo";
import { OverviewWeekly } from "./OverviewWeekly";
import "./mosaic.css";

const n = (value: number) => value.toLocaleString("en-US");

/** The market figures as one wall of colour blocks. Each block has one number to remember. */
export async function MosaicSection() {
  const [s, band] = await Promise.all([getOverviewStats(env.DB).catch((): OverviewStats | null => null), getRaisesBand(env.DB)]);
  if (!s || !s.open) return null;
  const familyMax = Math.max(1, ...s.families.map((f) => f.count)), topMax = Math.max(1, ...s.top.map((c) => c.count));
  const checked = formatEt(s.checkedAt);
  const ages = [["Under 90 days", s.age.under90], ["90 to 180 days", s.age.d90to180], ["180 days to a year", s.age.d180to365], ["Over a year", s.age.over365]] as const;
  return (
    <section className="mo" id="market" aria-label="The market in numbers">
      <div className="mo-week">
        <OverviewWeekly weeks={s.weeks.map((w) => ({ label: w.label, start: w.start, total: w.total, groups: w.groups }))}
          families={s.families.map((f) => ({ family: f.family, count: f.count, group: f.group }))} total={s.weeksTotal} since={s.weeksSince} />
      </div>
      <div className="mo-now">
        <h2>Open roles right now</h2>
        <p className="mo-big">{n(s.open)}</p>
        <p>{n(s.postedDay)} were posted in the last 24 hours. We read {n(s.sources)} company job boards{checked ? `, last ${etDayWord(s.checkedAt)} at ${checked} ET` : ""}.</p>
        <Link href="/postings">Browse all roles</Link>
      </div>
      <div className="mo-family">
        <h2>Roles by family</h2>
        <ul>{s.families.slice(0, 7).map((f) => (
          <li key={f.family}><Link href={`/postings?family=${encodeURIComponent(f.family)}`}><span>{f.family}</span><span>{n(f.count)}</span><i style={{ width: `${(f.count / familyMax) * 100}%` }} /></Link></li>
        ))}</ul>
      </div>
      <div className="mo-top">
        <h2>Who is hiring most</h2>
        <ol>{s.top.slice(0, 8).map((c) => (
          <li key={c.slug}><Link href={`/company/${c.slug}`}><HeroLogo domain={c.domain} name={c.name} size={30} /><span>{c.name}</span><i><i style={{ width: `${(c.count / topMax) * 100}%` }} /></i><b>{n(c.count)}</b></Link></li>
        ))}</ol>
      </div>
      <div className="mo-age">
        <h2>Listed for more than 90 days</h2>
        <p className="mo-big">{s.over90Pct}%</p>
        <div className="mo-agebar" role="img" aria-label={ages.map(([label, count]) => `${label}: ${n(count)}`).join(", ")}>{ages.map(([label, count]) => count ? <i key={label} style={{ flexGrow: count }} /> : null)}</div>
        <dl>{ages.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{n(count)}</dd></div>)}</dl>
      </div>
      {band?.fresh.count ? (
        <div className="mo-raised">
          <h2>Raised in the last 14 days</h2>
          <p className="mo-big">{formatAmount(band.fresh.totalUsd)}</p>
          <p>{n(band.fresh.count)} companies in the United States and Canada. New money often comes before new jobs.</p>
          <Link href="/raises">See every raise</Link>
        </div>
      ) : null}
    </section>
  );
}
