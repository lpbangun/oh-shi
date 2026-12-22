import Link from "next/link";
import { env } from "cloudflare:workers";
import { getOverviewStats, formatEt, etDayWord, type OverviewStats } from "@/lib/home/overview-stats";
import { HeroLogo } from "./HeroLogo";
import { OverviewWeekly } from "./OverviewWeekly";
import "./hero.css";

const n = (v: number) => v.toLocaleString("en-US");
const pct = (v: number, total: number) => (total ? `${((v / total) * 100).toFixed(1)}%` : "0.0%");

/** The four figures under the hero. */
export async function KeyFigures() {
  const s = await getOverviewStats(env.DB).catch(() => null);
  if (!s || s.open === 0) return null;
  const figures = [[n(s.open), "Open roles"], [n(s.companies), "Companies hiring"], [n(s.postedDay), "Posted in the last 24 hours"], [`${s.over90Pct}%`, "Listed over 90 days"]];
  return (
    <div className="a-wrap">
      <div className="ov-kpis">
        {figures.map(([value, label]) => <div key={label} className="ov-kpi"><div className="a-num a-num-m">{value}</div><div className="ov-kpi-label">{label}</div></div>)}
      </div>
    </div>
  );
}

export async function OverviewSection() {
  let s: OverviewStats | null = null;
  try {
    s = await getOverviewStats(env.DB);
  } catch {
    s = null;
  }
  if (!s || s.open === 0) return null;

  const checked = formatEt(s.checkedAt);
  const famMax = Math.max(1, ...s.families.map((f) => f.count));
  const topMax = Math.max(1, ...s.top.map((c) => c.count));
  const ageRows = [
    { label: "Under 90 days", count: s.age.under90, cls: "ov-age-0" },
    { label: "90 to 180 days", count: s.age.d90to180, cls: "ov-age-1" },
    { label: "180 days to a year", count: s.age.d180to365, cls: "ov-age-2" },
    { label: "Over a year", count: s.age.over365, cls: "ov-age-3" },
  ];
  return (
      <div className="a-wrap ov-block" id="market">
        <div className="a-grid-wide ov-top">
          <OverviewWeekly
            weeks={s.weeks.map((w) => ({ label: w.label, start: w.start, total: w.total, groups: w.groups }))}
            families={s.families.map((f) => ({ family: f.family, count: f.count, group: f.group }))}
            total={s.weeksTotal} since={s.weeksSince}
          />
          <div className="a-tint ov-now">
            <h2 className="a-h3 ov-card-title">Open roles right now</h2>
            <div className="ov-now-foot">
              <span className="a-num a-num-xl ov-now-num">{n(s.open)}</span>
              <Link href="/postings" className="ov-browse">Browse all roles &rarr;</Link>
            </div>
            <div className="ov-qa">
              <div><strong>How fresh is this?</strong>
                <p>{checked ? <>Checked {etDayWord(s.checkedAt)} at <span className="a-mono">{checked} ET</span>.</> : "Checked continuously."}</p></div>
              <div><strong>How many are new?</strong><p>{n(s.postedDay)} published by the companies in the last 24 hours.</p></div>
              <div><strong>Where do they come from?</strong><p>{n(s.sources)} company careers pages, read directly.</p></div>
            </div>
          </div>
        </div>

        <div className="a-grid-narrow ov-bottom">
          <div className="ov-stack-col">
            <div className="a-card">
              <h2 className="a-h3 ov-card-title ov-mb">Roles by family</h2>
              {s.families.map((f) => (
                <div key={f.family} className="a-bar-row">
                  <span>{f.family}</span>
                  <span className="a-bar-track"><span className="a-bar" style={{ display: "block", width: `${(f.count / famMax) * 100}%` }} /></span>
                  <span className="a-mono">{n(f.count)}</span>
                </div>
              ))}
            </div>
            <div className="a-card">
              <h2 className="a-h3 ov-card-title ov-mb">
                How long roles have been open{" "}
                <span className="a-info" title="Age counts from the date the company published the role, or the day we first saw it if no date is given." aria-label="How age is measured">i</span>
              </h2>
              <div className="ov-agebar" role="img" aria-label="Open roles by age">
                {ageRows.map((r) => r.count > 0 ? <span key={r.label} className={r.cls} style={{ flexGrow: r.count }} /> : null)}
              </div>
              <div className="ov-agelist">
                {ageRows.map((r) => (
                  <div key={r.label} className="ov-agerow">
                    <i className={`ov-agedot ${r.cls}`} /><span>{r.label}</span>
                    <span className="a-mono">{n(r.count)} &middot; {pct(r.count, s.open)}</span>
                  </div>
                ))}
              </div>
              <p className="ov-foot a-mono">{n(s.over90)} open roles, {s.over90Pct}%, were first listed more than 90 days ago.</p>
            </div>
          </div>

          <div className="a-card">
            <h2 className="a-h3 ov-card-title ov-mb">Who is hiring most</h2>
            {s.top.map((c, i) => (
              <div key={c.slug} className="a-rank-row">
                <span className="a-rank">{String(i + 1).padStart(2, "0")}</span>
                <HeroLogo domain={c.domain} name={c.name} />
                <Link href={`/company/${c.slug}`} className="ov-rank-name">{c.name}</Link>
                <span className="a-bar-track"><span className="a-bar" style={{ display: "block", width: `${(c.count / topMax) * 100}%` }} /></span>
                <span className="a-mono">{n(c.count)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
  );
}
