import Link from "@/app/components/SiteLink";
import { formatListed, type PostingRow } from "@/lib/home/postings-shared";
import { PostingLogo } from "./PostingLogo";

/** Shows the year only when it is not the current one. */
function formatPosted(iso: string) {
  const year = iso.slice(0, 4);
  return year === String(new Date().getUTCFullYear()) ? formatListed(iso) : `${formatListed(iso)} ${year}`;
}

/** `detail` (the postings page) shows the employer's posting date and a link to the original posting. */
export function PostingRows({ rows, detail = false }: { rows: PostingRow[]; detail?: boolean }) {
  return (
    <>
      {rows.map((r) => {
        const date = !detail ? formatListed(r.firstSeenAt)
          : r.closedAt ? `closed ${formatListed(r.closedAt)}`
          : r.postedAt ? formatPosted(r.postedAt) : "no date";
        const row = (
          <Link key={r.id} href={`/job/${r.id}`} className={r.closedAt ? "po-row is-closed" : "po-row"} data-job-id={r.id}>
            <PostingLogo domain={r.domain} name={r.company} />
            <span className="po-text">
              <span className="a-list-title" style={{ display: "block" }}>{r.title}</span>
              <span className="a-list-sub" style={{ display: "block" }}>{r.country ? <span className="a-country">{r.country}</span> : null}{r.company}{r.location ? ` · ${r.location}` : ""}{r.stage ? ` · ${r.stage}` : ""}</span>
              {r.whyClose ? <span className="a-list-sub" style={{ display: "block" }}>Not a full match: {r.whyClose}</span> : null}
              {r.pay ? <span className="po-pay-inline">{r.pay}</span> : null}
            </span>
            <span className="a-mono po-pay">{r.pay}</span>
            <span className="a-mono po-fam">{r.family}</span>
            <span className="a-mono po-date">{date}</span>
          </Link>
        );
        if (!detail) return row;
        return (
          <div key={r.id} className="po-item">
            {row}
            <a className="a-mono po-src" href={r.sourceUrl} target="_blank" rel="noreferrer" aria-label={`Original posting on ${r.sourceName}: ${r.title}, ${r.company}`}>{r.sourceName} ↗</a>
          </div>
        );
      })}
    </>
  );
}
