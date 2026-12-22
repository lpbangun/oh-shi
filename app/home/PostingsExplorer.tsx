"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { COUNTRY_OPTIONS, FAMILY_LABELS, postingsSearchParams, type PostingRow, type PostingsApiBody, type PostingsPage, type PostingsQuery } from "@/lib/home/postings-shared";
import { PostingRows } from "./PostingsRows";

const LIMIT = 40;

export function PostingsExplorer({ initial, initialQuery }: { initial: PostingsPage; initialQuery: Omit<PostingsQuery, "page"> }) {
  const [q, setQ] = useState(initialQuery.q);
  const [family, setFamily] = useState(initialQuery.family);
  const [country, setCountry] = useState(initialQuery.country);
  const [remote, setRemote] = useState(initialQuery.remote);
  const [pay, setPay] = useState(initialQuery.pay);
  const [sort, setSort] = useState<PostingsQuery["sort"]>(initialQuery.sort);
  const [rows, setRows] = useState<PostingRow[]>(initial.rows);
  const [total, setTotal] = useState(initial.total);
  const [nextPage, setNextPage] = useState<number | null>(initial.nextPage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const first = useRef(true);
  const loading = useRef(false);
  const gen = useRef(0);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const state = useRef({ q, family, country, remote, pay, sort, nextPage });
  useEffect(() => { state.current = { q, family, country, remote, pay, sort, nextPage }; });

  const load = useCallback(async (page: number, replace: boolean, ctrl?: AbortController) => {
    const s = state.current;
    const g = ++gen.current;
    loading.current = true;
    setBusy(true);
    setError(false);
    try {
      const params = postingsSearchParams({ q: s.q.trim(), family: s.family, country: s.country, remote: s.remote, pay: s.pay, sort: s.sort, page }, { limit: String(LIMIT) });
      const res = await fetch(`/api/v1/dashboard/postings?${params}`, { signal: ctrl?.signal });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as PostingsApiBody;
      if (g !== gen.current) return;
      setRows((prev) => (replace ? body.data : [...prev, ...body.data]));
      setTotal(body.page.total);
      setNextPage(body.page.next_page);
    } catch (e) {
      if ((e as Error).name === "AbortError" || g !== gen.current) return;
      setError(true);
    } finally {
      if (g === gen.current) { loading.current = false; setBusy(false); }
    }
  }, []);

  // Refetch on filter change and keep the URL in sync.
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const u = new URLSearchParams();
    if (q.trim()) u.set("q", q.trim());
    if (family) u.set("family", family);
    if (country) u.set("country", country);
    if (remote) u.set("remote", "1");
    if (pay) u.set("pay", "1");
    if (sort !== "listed") u.set("sort", sort);
    const qs = u.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
    const ctrl = new AbortController();
    const timer = setTimeout(() => { void load(1, true, ctrl); }, q ? 250 : 0);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [q, family, country, remote, pay, sort, load]);

  // Infinite scroll; the Load more button below is the fallback.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      const np = state.current.nextPage;
      if (entries[0]?.isIntersecting && np && !loading.current) void load(np, false);
    }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [load, nextPage, rows.length]);

  return (
    <div className="a-card po-card">
      <div className="po-controls">
        <input className="a-input po-search" type="search" placeholder="Role, company or city" aria-label="Search postings by role, company or city"
          value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="po-chips" role="group" aria-label="Role family">
          {["", ...FAMILY_LABELS].map((f) => (
            <button key={f || "all"} type="button" className="a-chip" aria-pressed={family === f} onClick={() => setFamily(f)}>{f || "All"}</button>
          ))}
        </div>
      </div>
      <div className="po-controls">
        <div className="po-chips" role="group" aria-label="Country">
          {COUNTRY_OPTIONS.map(([value, label]) => (
            <button key={value || "all"} type="button" className="a-chip" aria-pressed={country === value} onClick={() => setCountry(value)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="po-controls">
        <button type="button" className="a-chip" aria-pressed={remote} onClick={() => setRemote(!remote)}>Remote only</button>
        <button type="button" className="a-chip" aria-pressed={pay} onClick={() => setPay(!pay)}>Shows pay</button>
        <span className="a-mono a-muted" style={{ marginLeft: 6 }}>Sort</span>
        <button type="button" className="a-chip" aria-pressed={sort === "listed"} onClick={() => setSort("listed")}>Newest listed</button>
        <button type="button" className="a-chip" aria-pressed={sort === "listed_oldest"} onClick={() => setSort("listed_oldest")}>Oldest listed</button>
        <span className="a-mono po-note" style={{ marginLeft: "auto", flex: "none", minWidth: 0 }} aria-live="polite" data-testid="postings-total">
          {total.toLocaleString("en-US")} {total === 1 ? "posting" : "postings"}
        </span>
      </div>
      <div className="po-list" aria-busy={busy}>
        {error ? <p className="po-empty-list">Could not load postings. Try again in a moment.</p>
          : rows.length === 0 && !busy ? <p className="po-empty-list">No postings match those filters.</p>
          : <PostingRows rows={rows} />}
      </div>
      <div className="po-sentinel" ref={sentinel} />
      {nextPage ? (
        <div className="po-more">
          <button type="button" className="a-btn a-btn-ghost" disabled={busy} onClick={() => void load(nextPage, false)}>{busy ? "Loading" : "Load more"}</button>
        </div>
      ) : null}
    </div>
  );
}
