import Link from "next/link";
import "./longopen.css";
import { getLongOpenData, longDate, pct, shortDate, type ConcentrationRow } from "@/lib/home/long-open";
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

export async function LongOpenSection() {
  const data = await getLongOpenData().catch(() => null);
  if (!data) return null;
  const maxDays = Math.max(1, ...data.longest.map((role) => role.days));
  const asOf = longDate(data.asOf);
  return (
    <section id="long-open" className="a-section lo-section" aria-labelledby="lo-title">
      <div className="a-wrap">
        <div className="lo-top">
          <div className="a-card lo-card">
            <div className="a-card-head">
              <h2 className="a-h3" id="lo-title">Longest-open postings</h2>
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

          <div className="a-dark lo-dark">
            <div className="a-card-head">
              <h2 className="a-h3" id="lo-dark-title">Listed more than 90 days ago</h2>
              <Info text="Open roles first listed more than 90 days ago, out of all open roles with a usable listing date." />
            </div>
            <div className="a-num a-num-l lo-big">{nf.format(data.over90)}</div>
            <div className="a-mono lo-of">of {nf.format(data.total)} open roles, or {pct(data.over90, data.total)}</div>
            <div className="lo-prog" role="img" aria-label={`${pct(data.over90, data.total)} of open roles listed more than 90 days ago`}>
              <span style={{ width: pct(data.over90, data.total, 1) }} />
            </div>
            <dl className="lo-stats">
              {[
                ["Over 180 days", data.over180],
                ["Over a year", data.over365],
                ["Edited 30+ days after listing, still open", data.editedLate],
              ].map(([label, n]) => (
                <div key={label as string}>
                  <dt>{label}</dt>
                  <dd className="a-mono"><b>{nf.format(n as number)}</b><i>{pct(n as number, data.total, 1)}</i></dd>
                </div>
              ))}
            </dl>
            {data.excluded > 0 ? (
              <p className="a-small lo-excl">
                {nf.format(data.excluded)} open roles are left out: dates in the future or more than five years old, and boards where most roles share one publish date.
              </p>
            ) : null}
          </div>
        </div>

        <div className="a-card lo-card lo-conc">
          <div className="lo-conc-head">
            <h2 className="a-h3" id="lo-conc-title">Where long-open roles concentrate</h2>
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
            Each bar is one company&rsquo;s open roles, split by how long ago they were first listed. The figure on the right is the share listed more than 180 days ago. Read from {nf.format(data.total)} open postings on {asOf}. A role can stay open for good reasons, so treat this as a place to look, not a verdict.
          </p>
        </div>
      </div>
    </section>
  );
}
