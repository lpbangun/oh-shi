"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FilterCombo } from "@/app/components/FilterCombo";
import {
  COUNTRY_OPTIONS, FAMILY_LABELS, POSTED_OPTIONS, SORT_OPTIONS, STAGE_OPTIONS, sentence, defaultSort, postingsHref, postingsSearchParams, readPostingsFilters, sectorLabel, worthChecking,
  type PostingRow, type PostingsApiBody, type PostingsFacets, type PostingsFilters, type PostingsPage, type PostingsSort,
} from "@/lib/home/postings-shared";
import { PaySlider } from "./PaySlider";
import { PostingLogo } from "./PostingLogo";
import { PostingRows } from "./PostingsRows";
import { YearsSlider } from "./YearsSlider";

const LIMIT = 40;
/** Typing must stop for this long before the check, so that half a sentence is not checked. */
const CHECK_WAIT = 900;
/** When fewer jobs than this share of a page fit, the list does not load more by itself. */
const FEW_FIT = 0.25;
type Check = { misfits: ReadonlySet<string>; checked: number; busy: boolean; fewFit: boolean };
const NO_CHECK: Check = { misfits: new Set(), checked: 0, busy: false, fewFit: false };
const NONE = readPostingsFilters(new URLSearchParams());
const normalizeFilters = (filters: PostingsFilters): PostingsFilters =>
  filters.pitch && filters.status ? { ...filters, status: "" } : filters;
const NOT_COUNTED = -1;
const SORT_CHOICES: readonly PostingsSort[] = ["best", "posted", "comp_high"];
const sortLabel = (value: PostingsSort) =>
  value === "listed_oldest" ? "First on OH SHI" : SORT_OPTIONS.find(([id]) => id === value)?.[1] ?? value;
/** What a job must state to be in the list, by the filters and the search words. */
const rangeAsked = (filters: PostingsFilters, read: PostingsPage["read"]) => {
  const pay = Boolean(filters.minPay || filters.maxPay || read?.some(({ name }) => name === "min_pay" || name === "max_pay"));
  const experience = filters.myYears !== "" || Boolean(read?.some(({ name }) => name === "my_years"));
  return pay && experience ? "pay or experience" : pay ? "pay" : experience ? "experience" : "";
};

export function PostingsExplorer({ initial, initialFilters, facets }: { initial: PostingsPage; initialFilters: PostingsFilters; facets: PostingsFacets }) {
  const [filters, setFilters] = useState(() => normalizeFilters(initialFilters));
  const [rows, setRows] = useState<PostingRow[]>(initial.rows);
  const [total, setTotal] = useState(initial.total);
  const [understood, setUnderstood] = useState(initial.understood || null);
  const [read, setRead] = useState<NonNullable<PostingsPage["read"]>>(initial.read ?? []);
  /** Jobs hidden because they state no pay or no years; NOT_COUNTED until the list without them is there. */
  const [unstated, setUnstated] = useState(initial.unstated || 0);
  const [noMatch, setNoMatch] = useState(initial.noMatch || null);
  const [nextPage, setNextPage] = useState<number | null>(initial.nextPage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(Boolean(initial.failed));
  /** The daily stop (lib/daily-stop.ts) gives its own sentence; a new try does not help then. */
  const [paused, setPaused] = useState("");
  const [showMore, setShowMore] = useState(false);
  const [check, setCheck] = useState(NO_CHECK);
  const [showAll, setShowAll] = useState(false);
  const asked = useRef(new Set<string>());
  /** Counts the lists, so that a late check of the list before is dropped. */
  const list = useRef(0);
  const loaded = useRef(initial.failed ? "" : postingsHref(initialFilters));
  // A page that came without its list asks once more after a short wait.
  const firstWait = useRef(initial.failed ? 3000 : 0);
  const typing = useRef("");
  const chipsRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const chipFocus = useRef<number | null>(null);
  const fieldId = useId();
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
        setRead(body.read ?? []);
        setUnstated(body.unstated || 0);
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

  /** Each filter is a step for the Back button; the letters of one search and one slide are one step. */
  const change = (patch: Partial<PostingsFilters>, from = "") => {
    const next = { ...filters, ...patch };
    // The first letter of a search changes the default order to "Best match", unless the reader chose one.
    if ("q" in patch && filters.sort === defaultSort(filters.q)) next.sort = defaultSort(next.q);
    const nextRead = "q" in patch && !next.q.trim() ? [] : read;
    if (next.unstated && !rangeAsked(next, nextRead)) next.unstated = false;
    const isTyping = from === "q" || from === "years" || from === "pay";
    const target = postingsHref(next);
    if (target !== href) window.history[isTyping && typing.current === from ? "replaceState" : "pushState"](null, "", target);
    typing.current = isTyping ? from : "";
    setFilters(next);
  };

  const searchRef = useRef<HTMLInputElement>(null);
  // Words that the reader typed before the code of the page was ready count too.
  useEffect(() => {
    const typed = searchRef.current?.value ?? "";
    if (typed !== filters.q) change({ q: typed }, "q");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const back = () => {
      if (window.location.pathname !== "/postings") return;
      typing.current = "";
      setFilters(normalizeFilters(readPostingsFilters(new URLSearchParams(window.location.search))));
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  useEffect(() => {
    const index = chipFocus.current;
    if (index === null) return;
    chipFocus.current = null;
    const buttons = chipsRef.current?.querySelectorAll<HTMLButtonElement>("button");
    const next = buttons?.[index];
    (next ?? moreRef.current)?.focus();
  }, [filters]);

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
  const moreCount = (["sector", "stage", "company", "posted", "country", "remote"] as const)
    .filter((name) => Boolean(filters[name])).length;
  const hasAny = Boolean(
    filters.q.trim() || filters.family || filters.myYears || filters.location || filters.minPay || filters.maxPay || filters.pay
    || filters.status || filters.pitch || filters.unstated || moreCount
  );
  /** What the search words already ask for, so that a control does not say "Any" beside it. */
  const fromWords = (...names: string[]) => (filters.q.trim() ? read.find(({ name }) => names.includes(name))?.label : undefined);
  const askedRange = rangeAsked(filters, read);
  const oldList = filters.pitch ? "Open applications" : filters.status === "closed" ? "Closed jobs" : filters.status === "all" ? "Open and closed" : "";
  const sortOptions: Array<readonly [PostingsSort, string]> = SORT_OPTIONS
    .filter(([value]) => SORT_CHOICES.includes(value) && (value !== "best" || filters.q.trim()))
    .map(([value, label]) => [value, label] as const);
  if (!SORT_CHOICES.includes(filters.sort)) sortOptions.push([filters.sort, sortLabel(filters.sort)]);
  const closed = !filters.pitch && filters.status === "closed";
  const countWord = filters.pitch
    ? (total === 1 ? "open application" : "open applications")
    : closed ? (total === 1 ? "closed job" : "closed jobs")
    : (total === 1 ? "job" : "jobs");
  const chips: Array<{ label: string; patch: Partial<PostingsFilters> }> = [];
  if (oldList) chips.push({ label: oldList, patch: filters.pitch ? { pitch: false, status: "" } : { status: "" } });
  if (!showMore) {
    if (filters.sector) chips.push({ label: sectorLabel(filters.sector), patch: { sector: "" } });
    if (filters.stage) chips.push({
      label: STAGE_OPTIONS.find(([value]) => value === filters.stage)?.[1] || filters.stage, patch: { stage: "" },
    });
    if (filters.company) chips.push({
      label: facets.companies.find((company) => company.slug === filters.company)?.name || filters.company, patch: { company: "" },
    });
    if (filters.posted) chips.push({
      label: POSTED_OPTIONS.find(([value]) => value === filters.posted)?.[1] || filters.posted, patch: { posted: "" },
    });
    if (filters.country) chips.push({
      label: COUNTRY_OPTIONS.find(([value]) => value === filters.country)?.[1] || filters.country, patch: { country: "" },
    });
    if (filters.remote) chips.push({ label: "Remote only", patch: { remote: false } });
  }
  const removeChip = (index: number, patch: Partial<PostingsFilters>) => {
    chipFocus.current = index;
    change(patch);
  };
  const stageId = `${fieldId}-stage`;
  const postedId = `${fieldId}-posted`;
  const countryId = `${fieldId}-country`;
  const workId = `${fieldId}-work`;

  return (
    <div className="a-card po-card">
      <div className="po-filters">
        <input ref={searchRef} autoComplete="off" className="a-input po-search" type="search" placeholder="Describe the job you want" aria-label="Describe the job you want"
          value={filters.q} onChange={(e) => change({ q: e.target.value }, "q")} />
        <select className={filters.family ? "a-input po-select po-role is-set" : "a-input po-select po-role"} aria-label="Role" value={filters.family} onChange={(e) => change({ family: e.target.value })}>
          <option value="">{fromWords("role", "field") ? "From search" : "Any role"}</option>
          {FAMILY_LABELS.map((label) => <option key={label} value={label}>{label}</option>)}
        </select>
        <FilterCombo label="Place" placeholder={fromWords("location") ? sentence(fromWords("location")!).slice(0, -1) : "Any place"} value={filters.location} options={places} allowText onChange={(location) => change({ location })} />
        <button ref={moreRef} type="button" className="a-input po-select po-extra-btn" aria-expanded={showMore} aria-controls="po-more-filters"
          onClick={() => setShowMore(!showMore)}>
          <span className="po-more-text">More filters{moreCount ? ` (${moreCount})` : ""} <span className="po-extra-hint">stage, industry, date</span></span>
        </button>
        <div id="po-more-filters" className="po-extra" hidden={!showMore}>
          <div className="po-extra-grid">
            <div className="po-field">
              <span className="po-field-label" aria-hidden="true">Industry</span>
              <FilterCombo label="Industry" placeholder="Any" value={filters.sector} options={sectors} onChange={(sector) => change({ sector })} />
            </div>
            <div className="po-field">
              <label className="po-field-label" htmlFor={stageId}>Stage</label>
              <select id={stageId} className={filters.stage ? "a-input po-select is-set" : "a-input po-select"} value={filters.stage} onChange={(e) => change({ stage: e.target.value })}>
                {STAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="po-field">
              <span className="po-field-label" aria-hidden="true">Company</span>
              <FilterCombo label="Company" placeholder="Any" value={filters.company} options={companies} onChange={(company) => change({ company })} />
            </div>
            <div className="po-field">
              <label className="po-field-label" htmlFor={postedId}>Posted</label>
              <select id={postedId} className={filters.posted ? "a-input po-select is-set" : "a-input po-select"} value={filters.posted} onChange={(e) => change({ posted: e.target.value })}>
                {POSTED_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="po-field">
              <label className="po-field-label" htmlFor={countryId}>Country</label>
              <select id={countryId} className={filters.country ? "a-input po-select is-set" : "a-input po-select"} value={filters.country} onChange={(e) => change({ country: e.target.value })}>
                {COUNTRY_OPTIONS.map(([value, label]) => <option key={value || "all"} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="po-field">
              <label className="po-field-label" htmlFor={workId}>Work place</label>
              <select id={workId} className={filters.remote ? "a-input po-select is-set" : "a-input po-select"} value={filters.remote ? "1" : ""} onChange={(e) => change({ remote: e.target.value === "1" })}>
                <option value="">Any</option>
                <option value="1">Remote only</option>
              </select>
            </div>
          </div>
        </div>
        <YearsSlider myYears={filters.myYears} fromWords={fromWords("max_years", "my_years", "entry_level")} onChange={(myYears) => change({ myYears }, "years")}
          onSlideStart={() => { typing.current = ""; }} onSlideEnd={() => { typing.current = ""; }} />
        <PaySlider minPay={filters.minPay} maxPay={filters.maxPay} pay={filters.pay} fromWords={fromWords("min_pay", "max_pay")}
          onChange={(patch) => change(patch, "pay")}
          onSlideStart={() => { typing.current = ""; }} onSlideEnd={() => { typing.current = ""; }} />
      </div>
      <div className="po-bar">
        <span className="po-count" aria-live="polite" data-testid="postings-total">
          {error ? "The number of jobs did not load"
            : <><b className="a-num">{total.toLocaleString("en-US")}</b> {countWord}</>}
        </span>
        {chips.length ? (
          <div className="po-chips" ref={chipsRef}>
            {chips.map((chip, index) => (
              <button key={`${chip.label}-${index}`} type="button" className="a-chip po-remove" aria-label={`Remove: ${chip.label}`}
                onClick={() => removeChip(index, chip.patch)}>
                <span className="po-chip-text">{chip.label}</span> <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        ) : null}
        {hasAny ? <button type="button" className="a-link po-reset" onClick={() => change({ ...NONE, sort: filters.sort === "best" ? NONE.sort : filters.sort })}>Clear all</button> : null}
        <label className="po-sort">Sort
          <select className="a-input po-select" value={filters.sort} onChange={(e) => change({ sort: e.target.value as PostingsSort })}>
            {sortOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      <p className="po-unstated" aria-live="polite" data-testid="postings-unstated">
        {askedRange && (filters.unstated || unstated) ? <>
          {filters.unstated ? `Includes jobs that do not state ${askedRange}.`
            : unstated === NOT_COUNTED ? `Leaves out jobs that do not state ${askedRange}.`
            : `${unstated.toLocaleString("en-US")} more ${unstated === 1 ? "job fits but does" : "jobs fit but do"} not state ${askedRange}.`}{" "}
          {/* One button for both, so that the keyboard focus stays while the list loads. */}
          <button type="button" className="a-link po-reset" onClick={() => { setUnstated(NOT_COUNTED); change({ unstated: !filters.unstated }); }}>
            {filters.unstated ? "Hide them" : "Show them too"}
          </button>
        </> : null}
      </p>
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
          <p className="po-empty-list">The jobs did not load. The site is busy for a moment.{" "}
            <button type="button" className="a-link po-reset" onClick={() => void load(filters, 1)}>Try again</button></p>
        )
          : rows.length === 0 && !busy ? <p className="po-empty-list">No jobs match those filters.</p>
          : <PostingRows rows={visible} />}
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
