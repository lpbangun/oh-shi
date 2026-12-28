import { cache } from "react";
import Link from "@/app/components/SiteLink";
import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { homeCopy } from "@/lib/home/home-copy";
import { shortDate } from "@/lib/home/long-open";
import { oldAsNew, type OldAsNew, type OldAsNewRow } from "@/lib/home/old-as-new";
import { singleRoleSql } from "@/lib/posting-kind";
import { HeroLogo } from "./HeroLogo";
import "./oldnew.css";

const n = (value: number) => value.toLocaleString("en-US");

export const loadOldAsNew = cache(async (): Promise<OldAsNew | null> => {
  const read = async () => {
    await ensureDatabase();
    const { results } = await env.DB.prepare(`SELECT j.id, j.title, j.location, c.name AS company, c.slug, c.domain,
        j.published_at AS published, j.first_seen_at AS seen, j.source_updated_at AS updated
      FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.status = 'verified_open' AND ${singleRoleSql("j")}`).all<OldAsNewRow>();
    return oldAsNew(results);
  };
  try {
    return await homeCopy(env.DB, "old-as-new", read);
  } catch (error) {
    console.error("old as new failed", error);
    return null;
  }
});

/** Old jobs with a new date, and one job listed many times. Dates and counts only, no verdict. */
export async function OldAsNewSection() {
  const data = await loadOldAsNew();
  if (!data || !data.redated) return null;
  const most = Math.max(1, ...data.examples.map((row) => row.days));
  return (
    <section className="on" id="old-as-new" data-screen="Old jobs, new dates" aria-labelledby="on-title">
      <div className="on-side">
        <h2 className="a-h2" id="on-title">Old jobs that look new</h2>
        <p className="on-big">{n(data.redated)}</p>
        <p className="on-lead">open roles show a new date at least 30 days after they were first listed. That is {Math.max(1, Math.round((data.redated / data.open) * 100))}% of the {n(data.open)} open roles.</p>
        <details className="on-how">
          <summary>How we check</summary>
          <ol>
            <li>We keep the first date of each role: the first publish date, or the day we first saw it.</li>
            <li>We compare it with the date that the careers page shows now. Job sites can copy the new date.</li>
            <li>We count roles with the same company, title and place.</li>
          </ol>
          <p>A new date can be a repost, a small edit or an automatic update. For {n(data.bulk)} of these roles, the company changed most dates on one day, which looks automatic. So we show dates, and we do not call a job a ghost job.</p>
        </details>
      </div>
      <div className="on-main">
        <h3>First listed, and the date it shows now</h3>
        <ol className="on-list">
          {data.examples.map((row) => (
            <li key={row.id}>
              <Link href={`/job/${row.id}`}>
                <HeroLogo domain={row.domain} name={row.company} size={34} />
                <span className="on-name"><b>{row.title}</b><span>{row.company}</span></span>
                <span className="on-time">
                  <span className="on-bar" style={{ width: `${Math.max(18, (row.days / most) * 100)}%` }} />
                  <span className="on-dates"><span><i>Listed </i>{shortDate(row.first, row.first.slice(0, 4) !== row.shown.slice(0, 4))}</span><span><i>Shown as new </i>{shortDate(row.shown, false)}</span></span>
                </span>
                <span className="on-days">{n(row.days)} days</span>
              </Link>
            </li>
          ))}
        </ol>
        {data.same.length ? (
          <>
            <h3>The same job, listed many times</h3>
            <ul className="on-same">
              {data.same.map((row) => (
                <li key={row.id}><Link href={`/job/${row.id}`}><span className="on-marks" aria-hidden="true">{Array.from({ length: Math.min(row.count, 12) }, (_, index) => <i key={index} />)}</span><b>{row.count} times</b><span className="on-same-name">{row.title}</span><span>{row.company}{row.place ? `, ${row.place}` : ""}</span></Link></li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </section>
  );
}
