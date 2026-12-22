import Link from "next/link";
import { formatListed, type PostingRow } from "@/lib/home/postings-shared";
import { PostingLogo } from "./PostingLogo";

export function PostingRows({ rows }: { rows: PostingRow[] }) {
  return (
    <>
      {rows.map((r) => (
        <Link key={r.id} href={`/job/${r.id}`} className="po-row" data-job-id={r.id}>
          <PostingLogo domain={r.domain} name={r.company} />
          <span className="po-text">
            <span className="a-list-title" style={{ display: "block" }}>{r.title}</span>
            <span className="a-list-sub" style={{ display: "block" }}>{r.country ? <span className="a-country">{r.country}</span> : null}{r.company}{r.stage ? ` · ${r.stage}` : ""}{r.location ? ` · ${r.location}` : ""}</span>
            {r.pay ? <span className="po-pay-inline">{r.pay}</span> : null}
          </span>
          <span className="a-mono po-pay">{r.pay}</span>
          <span className="a-mono po-fam">{r.family}</span>
          <span className="a-mono po-date">{formatListed(r.firstSeenAt)}</span>
        </Link>
      ))}
    </>
  );
}
