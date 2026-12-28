"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FilterCombo } from "@/app/components/FilterCombo";
import {
  COUNTRY_OPTIONS, FAMILY_LABELS, MIN_PAY_OPTIONS, POSTED_OPTIONS, SORT_OPTIONS, STAGE_OPTIONS, STATUS_OPTIONS, defaultSort, postingsHref, postingsSearchParams, readPostingsFilters, sectorLabel, worthChecking,
  type PostingRow, type PostingsApiBody, type PostingsFacets, type PostingsFilters, type PostingsPage, type PostingsSort,
} from "@/lib/home/postings-shared";
import { PostingLogo } from "./PostingLogo";
import { PostingRows } from "./PostingsRows";

const LIMIT = 40;
/** Typing must stop for this long before the check, so that half a sentence is not checked. */
const CHECK_WAIT = 900;
/** When fewer jobs than this share of a page fit, the list does not load more by itself. */
const FEW_FIT = 0.25;
type Check = { misfits: ReadonlySet<string>; checked: number; busy: boolean; fewFit: boolean };
const NO_CHECK: Check = { misfits: new Set(), checked: 0, busy: false, fewFit: false };
const NONE = readPostingsFilters(new URLSearchParams());

export function PostingsExplorer({ initial, initialFilters, facets }: { initial: PostingsPage; initialFilters: PostingsFilters; facets: PostingsFacets }) {
  const [filters, setFilters] = useState(initialFilters);
  const [rows, setRows] = useState<PostingRow[]>(initial.rows);
  const [total, setTotal] = useState(initial.total);
  const [understood, setUnderstood] = useState(initial.understood || null);
  const [noMatch, setNoMatch] = useState(initial.noMatch || null);
  const [nextPage, setNextPage] = useState<number | null>(initial.nextPage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(Boolean(initial.failed));
  /** The daily stop (lib/daily-stop.ts) gives its own sentence; a new try does not help then. */
  const [paused, setPaused] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [check, setCheck] = useState(NO_CHECK);
  const [showAll, setShowAll] = useState(false);
  const asked = useRef(new Set<string>());
  /** Counts the lists, so that a late check of the list before is dropped. */
  const list = useRef(0);
  const loaded = useRef(initial.failed ? "" : postingsHref(initialFilters));
  // A page that came without its list asks once more after a short wait.
  const firstWait = useRef(initial.failed ? 3000 : 0);
  const typing = useRef(false);
  const loading = useRef(false);
  const gen = useRef(0);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const href = postingsHref(filters);

  const load = useCallback(async (wanted: PostingsFilters, page: number, ctrl?: AbortController) => {
    const g = ++gen.current;
    loading.current = true;
    setBusy(true);
    setError(false);
    try {
      const params = postingsSearchParams({ ...wanted, q: wanted.q.trim(), page }, { limit: String(LIMIT) });
      const res = await fetch(`/api/v1/dashboard/postings?${params}`, { signal: ctrl?.signal });
      if (!res.ok) {
        const refusal = await res.json().catch(() => null) as { error?: string; message?: string } | null;
        if (g === gen.current) setPaused(refusal?.error === "paused" ? refusal.message || "" : "");
        throw new Error(String(res.status));
      }
      const body = (await res.json()) as PostingsApiBody;
      if (g !== gen.current) return;
      if (page === 1) {
        list.current += 1;
        asked.current = new Set();
        setCheck(NO_CHECK);
        setShowAll(false);
      }
      setRows((prev) => (page === 1 ? body.data : [...prev, ...body.data]));
      setTotal(body.page.total);
      setUnderstood(body.understood || null);
      setNoMatch(body.no_match || null);
      setNextPage(body.page.next_page);
      if (page === 1) loaded.current = postingsHref(wanted);
    } catch (e) {
      if ((e as Error).name === "AbortError" || g !== gen.current) return;
      setError(true);
    } finally {
      if (g === gen.current) { loading.current = false; setBusy(false); }
    }
  }, []);

  /** Each filter is a step for the Back button; the letters of one search are one step. */
  const change = (patch: Partial<PostingsFilters>) => {
    const next = { ...filters, ...patch };
    // The first letter of a search changes the default order to "Best match", unless the reader chose one.
    if ("q" in patch && filters.sort === defaultSort(filters.q)) next.sort = defaultSort(next.q);
    const isTyping = "q" in patch;
    const target = postingsHref(next);
    if (target !== href) window.history[isTyping && typing.current ? "replaceState" : "pushState"](null, "", target);
    typing.current = isTyping;
    setFilters(next);
  };

  useEffect(() => {
    const back = () => {
      if (window.location.pathname !== "/postings") return;
      typing.current = false;
      setFilters(readPostingsFilters(new URLSearchParams(window.location.search)));
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  useEffect(() => {
    if (href === loaded.current && !loading.current) return;
    const ctrl = new AbortController();
    const wait = typing.current ? 250 : firstWait.current;
    const timer = setTimeout(() => { firstWait.current = 0; void load(filters, 1, ctrl); }, wait);
    return () => { clearTimeout(timer); ctrl.abort(); };
    // href holds every filter value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [href, load]);

  // The list shows at once. Then a model compares its jobs with the sentence, and the ones that do not fit are hidden.
  const canCheck = worthChecking(filters.q) && filters.sort === "best" && !noMatch && !error;
  useEffect(() => {
    const ids = rows.map(({ id }) => id).filter((id) => !asked.current.has(id)).slice(0, LIMIT);
    if (!canCheck || !ids.length || href !== loaded.current) return;
    const timer = setTimeout(async () => {
      const mine = list.current;
      for (const id of ids) asked.current.add(id);
      setCheck((before) => ({ ...before, busy: true }));
      const answer = await fetch("/api/v1/dashboard/postings/check", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q: filters.q.trim(), ids }),
      }).then((res) => (res.ok ? res.json() as Promise<{ checked: boolean; misfits: string[] }> : null)).catch(() => null);
      if (mine !== list.current) return;
      setCheck((before) => (answer?.checked ? {
        misfits: new Set([...before.misfits, ...answer.misfits]), checked: before.checked + ids.length, busy: false,
        fewFit: answer.misfits.length > ids.length * (1 - FEW_FIT),
      } : { ...before, busy: false }));
    }, CHECK_WAIT);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, href, canCheck]);
  const fitting = rows.filter(({ id }) => !check.misfits.has(id));
  const noneFit = check.misfits.size > 0 && fitting.length === 0;
  const visible = showAll || noneFit ? rows : fitting;

  // Infinite scroll; the Load more button below is the fallback.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !nextPage || check.fewFit || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !loading.current && href === loaded.current) void load(filters, nextPage);
    }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, nextPage, rows.length, href, check.fewFit]);

  const places = useMemo(() => facets.places.map((p) => ({ value: p.label, label: p.label, count: p.open })), [facets]);
  const companies = useMemo(() => facets.companies.map((c) => ({
    value: c.slug, label: c.name, count: c.open, icon: <PostingLogo domain={c.domain} name={c.name} />,
  })), [facets]);
  const sectors = useMemo(() => facets.sectors.map((s) => ({ value: s.sector, label: sectorLabel(s.sector), count: s.open })), [facets]);
  const active = (["family", "location", "company", "sector", "country", "posted", "stage", "minPay", "status", "remote", "pay", "pitch"] as const).filter((name) => filters[name]).length;
  const closed = filters.status === "closed";

  return (
    <div className="a-card po-card">
      <div className="po-top">
        <input className="a-input" type="search" placeholder="Role, company or city" aria-label="Search postings by role, company or city"
          value={filters.q} onChange={(e) => change({ q: e.target.value })} />
        <button type="button" className="a-chip po-filter-toggle" aria-expanded={showFilters} aria-controls="po-filters" onClick={() => setShowFilters(!showFilters)}>
          Filters{active ? ` (${active})` : ""}
        </button>
      </div>
      <div id="po-filters" className={showFilters ? "po-filters is-open" : "po-filters"}>
        <div className="po-fields">
          <FilterCombo label="Place" placeholder="Any place" value={filters.location} options={places} allowText onChange={(location) => change({ location })} />
          <FilterCombo label="Company" placeholder="Any company" value={filters.company} options={companies} onChange={(company) => change({ company })} />
          <FilterCombo label="Company category" placeholder="Any category" value={filters.sector} options={sectors} onChange={(sector) => change({ sector })} />
          <select className={filters.stage ? "a-input po-select is-set" : "a-input po-select"} aria-label="Company stage" value={filters.stage} onChange={(e) => change({ stage: e.target.value })}>
            {STAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select className={filters.minPay ? "a-input po-select is-set" : "a-input po-select"} aria-label="Pay for one year" value={filters.minPay} onChange={(e) => change({ minPay: e.target.value })}>
            {MIN_PAY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select className={filters.posted ? "a-input po-select is-set" : "a-input po-select"} aria-label="Date posted" value={filters.posted} onChange={(e) => change({ posted: e.target.value })}>
            {POSTED_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select className={filters.status ? "a-input po-select is-set" : "a-input po-select"} aria-label="Open or closed" value={filters.status} onChange={(e) => change({ status: e.target.value })}>
            {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="po-chips" role="group" aria-label="Role family">
          {["", ...FAMILY_LABELS].map((f) => (
            <button key={f || "all"} type="button" className="a-chip" aria-pressed={filters.family === f} onClick={() => change({ family: f })}>{f || "All roles"}</button>
          ))}
        </div>
        <div className="po-controls">
          <div className="po-chips" role="group" aria-label="Country">
            {COUNTRY_OPTIONS.map(([value, label]) => (
              <button key={value || "all"} type="button" className="a-chip" aria-pressed={filters.country === value} onClick={() => change({ country: value })}>{label}</button>
            ))}
          </div>
          <span className="po-sep" aria-hidden="true" />
          <button type="button" className="a-chip" aria-pressed={filters.remote} onClick={() => change({ remote: !filters.remote })}>Remote only</button>
          <button type="button" className="a-chip" aria-pressed={filters.pay} onClick={() => change({ pay: !filters.pay })}>Shows pay</button>
          <button type="button" className="a-chip" aria-pressed={filters.pitch} onClick={() => change({ pitch: !filters.pitch })}
            title="Posts such as “General application” or “Create your own role”: no one role, you tell them what you want to do">Open to pitches</button>
        </div>
      </div>
      <div className="po-bar">
        <span className="po-count" aria-live="polite" data-testid="postings-total">
          {error ? "The number of postings did not load"
            : <><b className="a-num">{total.toLocaleString("en-US")}</b> {closed ? "closed " : ""}{filters.pitch
              ? (total === 1 ? "open application" : "open applications")
              : (total === 1 ? "posting" : "postings")}</>}
        </span>
        {active || filters.q ? <button type="button" className="a-link po-reset" onClick={() => change({ ...NONE, sort: filters.sort === "best" ? NONE.sort : filters.sort })}>Clear all</button> : null}
        <label className="po-sort">Sort
          <select className="a-input po-select" value={filters.sort} onChange={(e) => change({ sort: e.target.value as PostingsSort })}>
            {SORT_OPTIONS.filter(([value]) => value !== "best" || filters.q.trim()).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {filters.sort === "listed_oldest" ? <option value="listed_oldest">First on OH SHI</option> : null}
          </select>
        </label>
      </div>
      {understood && filters.q.trim() ? <p className="po-read" data-testid="postings-understood">{noMatch ? understood : `We read “${filters.q.trim()}” as: ${understood}.`}</p> : null}
      {check.busy || check.misfits.size ? (
        <p className="po-read" data-testid="postings-check" aria-live="polite">
          {check.busy ? "An AI model is comparing these jobs with your words…"
            : noneFit ? `An AI model compared ${check.checked} jobs with your words and found none that fits them all. These are the closest.`
            : <>An AI model compared {check.checked} jobs with your words. {check.misfits.size} {check.misfits.size === 1 ? "does" : "do"} not fit{showAll ? "" : check.misfits.size === 1 ? " and is hidden" : " and are hidden"}. It can be wrong.{" "}
              <button type="button" className="a-link po-reset" aria-pressed={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? "Hide them" : "Show them"}</button></>}
        </p>
      ) : null}
      <div className="po-list" aria-busy={busy}>
        {error && paused ? <p className="po-empty-list">{paused} <a className="a-link" href="/postings">See the newest jobs</a></p>
          : error ? (
          <p className="po-empty-list">The postings did not load. The site is busy for a moment.{" "}
            <button type="button" className="a-link po-reset" onClick={() => void load(filters, 1)}>Try again</button></p>
        )
          : rows.length === 0 && !busy ? <p className="po-empty-list">No postings match those filters.</p>
          : <PostingRows rows={visible} detail />}
      </div>
      <div className="po-sentinel" ref={sentinel} />
      {nextPage ? (
        <div className="po-more">
          <button type="button" className="a-btn a-btn-ghost" disabled={busy} onClick={() => void load(filters, nextPage)}>{busy ? "Loading" : "Load more"}</button>
        </div>
      ) : null}
    </div>
  );
}
