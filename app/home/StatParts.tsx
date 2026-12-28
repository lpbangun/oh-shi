import Link from "@/app/components/SiteLink";
import type { OverviewStats } from "@/lib/home/overview-stats";
import { HeroLogo } from "./HeroLogo";

const n = (value: number) => value.toLocaleString("en-US");

export function FamilyBars({ s, max = 7 }: { s: OverviewStats; max?: number }) {
  const top = Math.max(1, ...s.families.map((f) => f.count));
  return (
    <ul className="st-family">{s.families.slice(0, max).map((f) => (
      <li key={f.family}><Link href={`/postings?family=${encodeURIComponent(f.family)}`}><span>{f.family}</span><span>{n(f.count)}</span><i style={{ width: `${(f.count / top) * 100}%` }} /></Link></li>
    ))}</ul>
  );
}

export function TopCompanies({ s, max = 8 }: { s: OverviewStats; max?: number }) {
  const top = Math.max(1, ...s.top.map((c) => c.count));
  return (
    <ol className="st-top">{s.top.slice(0, max).map((c) => (
      <li key={c.slug}><Link href={`/company/${c.slug}`}><HeroLogo domain={c.domain} name={c.name} size={30} /><span className="st-name">{c.name}</span><i><i style={{ width: `${(c.count / top) * 100}%` }} /></i><b>{n(c.count)}</b></Link></li>
    ))}</ol>
  );
}

/** Only the listing date is known, so this gives reasons and no verdict. */
export const AGE_NOTE = "Some are hard to fill, some stay open all year, and some may be out of date. Look at the date before you apply.";

export function AgeSplit({ s }: { s: OverviewStats }) {
  const ages = [["Under 90 days", s.age.under90], ["90 to 180 days", s.age.d90to180], ["180 days to a year", s.age.d180to365], ["Over a year", s.age.over365]] as const;
  return (
    <>
      <div className="st-age" role="img" aria-label={ages.map(([label, count]) => `${label}: ${n(count)}`).join(", ")}>{ages.map(([label, count]) => count ? <i key={label} style={{ flexGrow: count }} /> : null)}</div>
      <dl className="st-ages">{ages.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{n(count)}</dd></div>)}</dl>
    </>
  );
}
