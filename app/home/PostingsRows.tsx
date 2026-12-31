import Link from "@/app/components/SiteLink";
import { formatListed, placeLine, type PostingRow, yearsNeeded } from "@/lib/home/postings-shared";
import { PostingLogo } from "./PostingLogo";

/** Shows the year only when it is not the current one. */
function formatPosted(iso: string) {
  const year = iso.slice(0, 4);
  return year === String(new Date().getUTCFullYear()) ? formatListed(iso) : `${formatListed(iso)} ${year}`;
}

export function PostingRows({ rows }: { rows: PostingRow[] }) {
  return (
    <>
      {rows.map((r) => {
        const date = r.closedAt ? `closed ${formatListed(r.closedAt)}`
          : r.postedAt ? formatPosted(r.postedAt) : "no date";
        const experience = yearsNeeded(r.years);
        const place = placeLine(r.location, r.country);
        const mobileMeta = [experience, r.pay].filter(Boolean).join(" · ");
        return (
          <Link key={r.id} href={`/job/${r.id}`} className={r.closedAt ? "po-row is-closed" : "po-row"} data-job-id={r.id}>
            <PostingLogo domain={r.domain} name={r.company} />
            <span className="po-text">
              <span className="a-list-title">{r.title}</span>
              <span className="a-list-sub po-sub">
                {r.company}{place ? <> · {place}</> : null}{r.stage ? <span className="po-stage"> · {r.stage}</span> : null}
              </span>
              {r.whyClose ? <span className="a-list-sub po-why">Not a full match: {r.whyClose}</span> : null}
              {mobileMeta ? <span className="po-meta-inline">{mobileMeta}</span> : null}
            </span>
            <span className="po-exp">{experience}</span>
            <span className="po-pay">{r.pay}</span>
            <span className={r.postedAt || r.closedAt ? "po-date" : "po-date is-muted"}>{date}</span>
          </Link>
        );
      })}
    </>
  );
}
