"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { FAMILY_LABELS, postingsSearchParams, type PostingsApiBody, type PostingsPage } from "@/lib/home/postings-shared";
import { PostingRows } from "./PostingsRows";

const PAGE_SIZE = 12;
const MAX_PAGES = 5;

/** Home "Newest postings" list: search, family chips, numbered pages. Data from the shared search API. */
export function PostingsPager({ initial }: { initial: PostingsPage }) {
  const [q, setQ] = useState("");
  const [family, setFamily] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PostingsPage>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setBusy(true);
      setError(false);
      try {
        const params = postingsSearchParams({ q: q.trim(), family, country: "", remote: false, pay: false, sort: "listed", page }, { limit: String(PAGE_SIZE), days: "7" });
        const res = await fetch(`/api/v1/dashboard/postings?${params}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as PostingsApiBody;
        setData({ rows: body.data, total: body.page.total, page: body.page.number, limit: body.page.limit, nextPage: body.page.next_page });
        setBusy(false);
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setError(true);
        setBusy(false);
      }
    }, q ? 250 : 0);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [q, family, page]);

  const pageCount = Math.max(1, Math.min(MAX_PAGES, Math.ceil(data.total / PAGE_SIZE)));
  const pick = (f: string) => { setFamily(f); setPage(1); };
  const seeAll = `/postings${family ? `?family=${encodeURIComponent(family)}` : ""}`;

  return (
    <>
      <div className="po-controls">
        <input className="a-input po-search" type="search" placeholder="Role, company or city" aria-label="Search postings by role, company or city"
          value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <div className="po-chips" role="group" aria-label="Role family">
          {["", ...FAMILY_LABELS].map((f) => (
            <button key={f || "all"} type="button" className="a-chip" aria-pressed={family === f} onClick={() => pick(f)}>{f || "All"}</button>
          ))}
        </div>
      </div>
      <div className="po-list" aria-busy={busy} aria-live="polite">
        {error ? <p className="po-empty-list">Could not load postings. Try again in a moment.</p>
          : data.rows.length === 0 ? <p className="po-empty-list">No postings match that search in the last 7 days.</p>
          : <PostingRows rows={data.rows} />}
      </div>
      <div className="po-pager">
        <div className="po-pages" role="navigation" aria-label="Pages">
          <span className="a-mono">Page</span>
          {Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => (
            <button key={n} type="button" className="po-page" aria-current={n === page ? "page" : undefined} aria-label={`Page ${n}`} onClick={() => setPage(n)}>{n}</button>
          ))}
          <button type="button" className="po-next" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>Next page</button>
        </div>
        <div className="po-showing">
          <span>Showing {Math.min(PAGE_SIZE, data.rows.length)} of {data.total.toLocaleString("en-US")} a page, up to {PAGE_SIZE * MAX_PAGES} here.</span>
          <Link href={seeAll} className="a-btn">See all {data.total.toLocaleString("en-US")} postings</Link>
        </div>
      </div>
    </>
  );
}
