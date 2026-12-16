import Link from "next/link";
import { formatCheckedEt } from "@/lib/home/postings-shared";
import { getPostingsOverview, queryPostings } from "@/lib/home/postings";
import { PostingsPager } from "./PostingsPager";
import "./postings.css";

export async function PostingsSection() {
  let overview: Awaited<ReturnType<typeof getPostingsOverview>> | null = null;
  let initial: Awaited<ReturnType<typeof queryPostings>> | null = null;
  try {
    [overview, initial] = await Promise.all([
      getPostingsOverview(),
      queryPostings(new URLSearchParams({ sort: "listed" }), { days: 7, limit: 12 }),
    ]);
  } catch (error) {
    console.error("postings section failed", error);
    return null;
  }
  const { families, topCompanies } = overview;
  const max = Math.max(1, ...families.map((f) => f.n));
  const [a, b, c] = topCompanies;
  const sentence = a
    ? `${a.name} posted the most, ${a.n} ${a.n === 1 ? "role" : "roles"}${b ? `, then ${b.name} with ${b.n}${c ? ` and ${c.name} with ${c.n}` : ""}` : ""}.`
    : "";
  const checked = formatCheckedEt(overview.checkedAt);

  return (
    <section className="a-wrap po-section" id="postings" aria-labelledby="po-48-title">
      <div className="po-stack">
        <div className="a-tint po-48">
          <div className="po-48-left">
            <h2 className="po-48-title" id="po-48-title">Posted in the last 48 hours</h2>
            <div className="a-num a-num-xl" aria-label={`${overview.last48} roles`}>{overview.last48.toLocaleString("en-US")}</div>
          </div>
          <div className="po-48-inset">
            {families.length === 0 ? <p className="po-empty">No new roles in the last 48 hours.</p> : families.map((f) => (
              <div className="a-bar-row" key={f.family}>
                <span>{f.family}</span>
                <span className="a-bar-track"><span className="a-bar" style={{ display: "block", width: `${Math.max(1, (f.n / max) * 100)}%` }} /></span>
                <span className="a-mono">{f.n}</span>
              </div>
            ))}
            {sentence ? <p className="po-48-note">{sentence}</p> : null}
          </div>
        </div>

        <div className="a-card po-card">
          <div className="po-head">
            <h2 className="a-h3">Newest postings</h2>
            <span className="a-mono po-note">{overview.last7.toLocaleString("en-US")} roles first listed in the last 7 days.{checked ? ` Checked ${checked}.` : ""}</span>
            <Link href="/postings" className="a-btn a-btn-ghost">Open the full list</Link>
          </div>
          <PostingsPager initial={initial} />
        </div>
      </div>
    </section>
  );
}
