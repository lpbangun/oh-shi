import Link from "@/app/components/SiteLink";
import "./longopen.css";
import { getLongOpenData, longDate, pct, shortDate, type ConcentrationRow } from "@/lib/home/long-open";
import { loadOldAsNew } from "./OldAsNew";
import { LongOpenLogo } from "./LongOpenLogo";

const nf = new Intl.NumberFormat("en-US");

function Info({ text }: { text: string }) {
  return <span className="a-info" role="img" aria-label={text} title={text} tabIndex={0}>i</span>;
}

function Segments({ row }: { row: ConcentrationRow }) {
  const parts = [
    { n: row.under90, c: "var(--age-0)", l: "Under 90 days" },
    { n: row.d90to180, c: "var(--age-1)", l: "90 to 180 days" },
    { n: row.d180to365, c: "var(--age-2)", l: "180 to 365 days" },
    { n: row.over365, c: "var(--age-3)", l: "Over a year" },
  ].filter((part) => part.n > 0);
  return (
    <div className="lo-seg" role="img" aria-label={parts.map((p) => `${p.l}: ${p.n}`).join(", ")}>
      {parts.map((part) => (
        <span key={part.l} style={{ flex: part.n, background: part.c }} />
      ))}
    </div>
  );
}

/** The phone page shows this short section. Its last line opens the two full sections. */
export async function OldJobsShort() {
  const [long, old] = await Promise.all([getLongOpenData().catch(() => null), loadOldAsNew()]);
  if (!long?.longest.length) return null;
  return (
    <section className="os" aria-labelledby="os-title">
      <h2 className="a-h2" id="os-title">Old jobs</h2>
      <p>A role can stay open for good reasons. Use this as a place to look, not as a verdict.</p>
      <div className="os-part">
        <p className="os-big">{nf.format(long.over365)}</p>
        <h3>open jobs were first listed more than a year ago</h3>
        <ol>{long.longest.slice(0, 3).map((role) => <li key={role.id}><Link href={`/job/${role.id}`}><span><b>{role.title}</b>{role.company}</span><i>{nf.format(role.days)} days</i></Link></li>)}</ol>
        <Link className="os-more" href="/postings?sort=posted_oldest">See the oldest open jobs</Link>
      </div>
      {old?.redated ? (
        <div className="os-part">
          <p className="os-big">{nf.format(old.redated)}</p>
          <h3>open jobs show a new date at least 30 days after they were first listed</h3>
          <ol>{old.examples.slice(0, 3).map((row) => <li key={row.id}><Link href={`/job/${row.id}`}><span><b>{row.title}</b>{row.company}</span><i>{nf.format(row.days)} days</i></Link></li>)}</ol>
        </div>
      ) : null}
      <details className="os-all"><summary><span>Show the full lists</span><span>Hide the full lists</span></summary></details>
    </section>
  );
}

export async function LongOpenSection() {
  const data = await getLongOpenData().catch(() => null);
  if (!data) return null;
  const maxDays = Math.max(1, ...data.longest.map((role) => role.days));
  const asOf = longDate(data.asOf);
  return (
    <section id="long-open" data-screen="Open for long" className="a-section lo-section" aria-labelledby="lo-head">
      <header className="sec-head sec-long"><div className="a-wrap">
        <h2 className="a-h2" id="lo-head">Open for a long time</h2>
        <p>A role can stay open for good reasons. Use this as a place to look, not as a verdict.</p>
      </div></header>
      <div className="a-wrap">
        <div className="lo-top">
          <div className="a-card lo-card">
            <div className="a-card-head">
              <h3 className="a-h3">Longest-open postings</h3>
              <Info text="The open roles with the oldest first-listed date. Age uses the publish date when the careers page gives one, otherwise the day we first saw the role." />
            </div>
            {data.longest.length ? (
              <ol className="lo-list">
                {data.longest.map((role, index) => (
                  <li key={role.id} className="lo-row">
                    <span className="lo-rank a-mono">{String(index + 1).padStart(2, "0")}</span>
                    <div className="lo-main">
                      <Link href={`/job/${role.id}`} className="lo-title">{role.title}</Link>
                      <div className="lo-sub a-mono">{role.company} · first listed {shortDate(role.listedAt)}</div>
                    </div>
                    <span className="lo-bar" aria-hidden="true"><span className="a-bar" style={{ width: `${Math.max(4, role.days / maxDays * 100)}%` }} /></span>
                    <span className="lo-days a-mono">{nf.format(role.days)} d</span>
                  </li>
                ))}
              </ol>
            ) : <p className="a-small">No dated open roles yet.</p>}
            <p className="a-small lo-foot">Days since the posting was first listed, as of {asOf}.</p>
          </div>

        <div className="a-card lo-card lo-conc">
          <div className="lo-conc-head">
            <h3 className="a-h3">Where long-open roles concentrate</h3>
            <ul className="lo-legend a-mono" aria-label="Legend">
              {[["Under 90 days", "var(--age-0)"], ["90 to 180", "var(--age-1)"], ["180 to 365", "var(--age-2)"], ["Over a year", "var(--age-3)"]].map(([l, c]) => (
                <li key={l}><i style={{ background: c }} />{l}</li>
              ))}
            </ul>
          </div>
          {data.concentration.length ? (
            <ol className="lo-conc-list">
              {data.concentration.map((row) => (
                <li key={row.slug} className="lo-conc-row">
                  <Link href={`/company/${row.slug}`} className="lo-co">
                    <LongOpenLogo domain={row.domain} name={row.name} />
                    <span className="lo-co-text">
                      <span className="lo-co-name">{row.name}</span>
                      <span className="a-mono lo-co-n">{nf.format(row.open)} open roles</span>
                    </span>
                  </Link>
                  <Segments row={row} />
                  <span className="lo-share a-mono">{pct(row.share180, 1)}</span>
                </li>
              ))}
            </ol>
          ) : <p className="a-small">No company has 20 or more dated open roles yet.</p>}
          <p className="a-small lo-foot">
            Each bar is one company&rsquo;s open roles, split by how long ago they were first listed. The figure on the right is the share listed more than 180 days ago. Read from {nf.format(data.total)} open postings on {asOf}.
          </p>
        </div>
        </div>
      </div>
    </section>
  );
}
