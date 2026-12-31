import { pageMeta } from "@/lib/page-meta";
import Link from "@/app/components/SiteLink";
import { PostingLogo } from "@/app/home/PostingLogo";
import { listCompanyRows } from "@/lib/home/companies";
import {
  COMPANIES_PAGE_SIZE, COMPANY_SORTS, companiesHref, firstDirection, readCompaniesQuery, selectCompanies, stageOptions,
  type CompaniesQuery, type CompanyRow, type CompanySort,
} from "@/lib/home/companies-table";
import { shortDate } from "@/lib/home/long-open";
import { postingsHref, sectorLabel } from "@/lib/home/postings-shared";
import { formatAmount } from "@/lib/raises-view";
import { AutoSubmitSelect } from "./AutoSubmitSelect";
import "@/app/home/postings.css";
import "./companies.css";

export const dynamic = "force-dynamic";
export const metadata = pageMeta({
  title: "Startups that hire",
  description: "Startups in the US and Canada that we follow, with stage, latest raise, open jobs and new jobs in the last 30 days.",
  path: "/companies",
});

const nf = new Intl.NumberFormat("en-US");
const NUMBER_COLUMNS = new Set<CompanySort>(["amount", "raised", "open", "fresh"]);

function monthYear(iso: string) {
  return shortDate(iso).replace(/^\d+ /, "");
}

function SortHeader({ id, label, query }: { id: CompanySort; label: string; query: CompaniesQuery }) {
  const on = query.sort === id;
  const next = on ? (query.dir === "asc" ? "desc" : "asc") : firstDirection(id);
  return (
    <span role="columnheader" aria-sort={on ? (query.dir === "asc" ? "ascending" : "descending") : "none"} className={NUMBER_COLUMNS.has(id) ? "ct-num" : undefined}>
      <Link href={companiesHref({ ...query, sort: id, dir: next, page: 1 })} className={on ? "ct-sort is-on" : "ct-sort"} scroll={false}>
        {label}<i aria-hidden="true">{on ? (query.dir === "asc" ? "↑" : "↓") : "↕"}</i>
      </Link>
    </span>
  );
}

const Unknown = () => <span className="ct-none"><span aria-hidden="true">–</span><span className="sr-only">not known</span></span>;

function Row({ row, most }: { row: CompanyRow; most: number }) {
  const raise = [row.stage, row.amountUsd ? formatAmount(row.amountUsd) : "", row.raisedOn ? monthYear(row.raisedOn) : ""].filter(Boolean).join(" · ");
  return (
    <div role="row" className="ct-row">
      <div role="cell" className="ct-co">
        <PostingLogo domain={row.domain} name={row.name} />
        <span>
          <Link href={`/company/${row.slug}`} className="ct-name">{row.name}</Link>
          <span className="ct-domain">{row.domain}</span>
        </span>
      </div>
      <div role="cell" className="ct-sector">
        {row.sector === "Other" ? <span className="ct-wide"><Unknown /></span> : row.sector}
        {raise ? <span className="ct-raise">{raise}</span> : null}
      </div>
      <div role="cell" className="ct-stage">{row.stage ? <span className="a-pill">{row.stage}</span> : <Unknown />}</div>
      <div role="cell" className="ct-num ct-amount">{row.amountUsd ? formatAmount(row.amountUsd) : <Unknown />}</div>
      <div role="cell" className="ct-num ct-date">{row.raisedOn ? <time dateTime={row.raisedOn}>{monthYear(row.raisedOn)}</time> : <Unknown />}</div>
      <div role="cell" className="ct-num ct-open">
        {row.open ? (
          <>
            <Link href={postingsHref({ company: row.slug })} aria-label={`${row.open} open ${row.open === 1 ? "job" : "jobs"} at ${row.name}`}>{nf.format(row.open)}</Link>
            <span className="ct-bar" aria-hidden="true" style={{ width: `${Math.max(3, (row.open / most) * 100)}%` }}>
              <i style={{ width: `${((row.fresh || 0) / row.open) * 100}%` }} />
            </span>
          </>
        ) : <span className="ct-none">0</span>}
      </div>
      <div role="cell" className="ct-num ct-fresh">
        {row.fresh === null ? <Unknown /> : row.fresh ? <Link href={postingsHref({ company: row.slug, posted: "30" })}>+{nf.format(row.fresh)}<span className="ct-lbl"> new</span></Link> : <span className="ct-none">0</span>}
      </div>
    </div>
  );
}

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    const one = Array.isArray(value) ? value[0] : value;
    if (one) asked.set(name, one);
  }
  const query = readCompaniesQuery(asked);
  const all = await listCompanyRows().catch((error) => {
    console.error("Companies could not load.", error);
    return null;
  });
  if (!all) {
    return (
      <main className="a-wrap">
        <header className="po-page-head">
          <h1 className="a-h1">Companies</h1>
          <p className="a-lede">The table did not load. The site is busy for a moment. <a className="a-link" href={companiesHref({ ...query })}>Try again</a></p>
        </header>
      </main>
    );
  }
  const found = selectCompanies(all, query);
  const pages = Math.max(1, Math.ceil(found.length / COMPANIES_PAGE_SIZE));
  const page = Math.min(query.page, pages);
  const start = (page - 1) * COMPANIES_PAGE_SIZE;
  const rows = found.slice(start, start + COMPANIES_PAGE_SIZE);
  const most = Math.max(1, ...all.map((row) => row.open));
  const sectors = [...new Set(all.map((row) => row.sector))].sort((a, b) => Number(a === "Other") - Number(b === "Other") || a.localeCompare(b));
  const filtered = Boolean(query.q || query.sector || query.stage || query.hiring);

  return (
    <main className="a-wrap">
      <header className="ph ph-companies">
        <h1 className="a-h1">Companies</h1>
        <p className="a-lede">
          {nf.format(all.length)} startups in the US and Canada. {nf.format(all.filter((row) => row.open > 0).length)} have open jobs now.{" "}
          <span className="ct-lede-wide">Select a column name to sort the table, or a number to see the jobs.</span>
          <span className="ct-lede-phone">Touch a company to open it, or a number to see its jobs.</span>
        </p>
      </header>

      <form action="/companies" method="get" role="search" aria-label="Filter companies" className="ct-form">
        <input className="a-input" type="search" name="q" defaultValue={query.q} key={`q-${query.q}`} placeholder="Company name or website" aria-label="Search companies by name or website" />
        <AutoSubmitSelect name="sector" defaultValue={query.sector} key={`c-${query.sector}`} aria-label="Industry" className={query.sector ? "a-input po-select is-set" : "a-input po-select"}>
          <option value="">Any industry</option>
          {sectors.map((sector) => <option key={sector} value={sector}>{sectorLabel(sector)}</option>)}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="stage" defaultValue={query.stage} key={`s-${query.stage}`} aria-label="Company stage" className={query.stage ? "a-input po-select is-set" : "a-input po-select"}>
          <option value="">Any stage</option>
          {stageOptions(all.map((row) => row.stage)).map((stage) => <option key={stage} value={stage}>{stage}</option>)}
        </AutoSubmitSelect>
        <span className="ct-form-sort">
          <AutoSubmitSelect name="sort" defaultValue={query.sort} key={`o-${query.sort}`} aria-label="Sort by" className="a-input po-select">
            {COMPANY_SORTS.map(([id, label]) => <option key={id} value={id}>Sort: {label}</option>)}
          </AutoSubmitSelect>
        </span>
        {query.dir !== firstDirection(query.sort) ? <input type="hidden" name="dir" value={query.dir} /> : null}
        {query.hiring ? <input type="hidden" name="hiring" value="1" /> : null}
        <button type="submit" className="a-btn">Search</button>
      </form>
      <div className="ct-meta">
        <span className="po-count"><b className="a-num" data-testid="companies-total">{nf.format(found.length)}</b> {found.length === 1 ? "company" : "companies"}</span>
        <Link href={companiesHref({ ...query, hiring: !query.hiring, page: 1 })} className={query.hiring ? "a-chip is-active" : "a-chip"} aria-current={query.hiring ? "true" : undefined}>Has open jobs</Link>
        {filtered ? <Link href={companiesHref({ sort: query.sort, dir: query.dir })} className="a-link">Clear all</Link> : null}
        <span className="ct-key"><i /> posted in the last 30 days</span>
      </div>

      {rows.length ? (
        <div role="table" aria-label="Companies" className="ct-table">
          <div role="row" className="ct-head">
            {COMPANY_SORTS.map(([id, label]) => <SortHeader key={id} id={id} label={label} query={query} />)}
          </div>
          {rows.map((row) => <Row key={row.slug} row={row} most={most} />)}
        </div>
      ) : <p className="ct-table po-empty-list">No companies match those filters.</p>}

      {pages > 1 ? (
        <nav className="po-pager" aria-label="Pages">
          <span className="a-mono a-muted">{start + 1}–{start + rows.length} of {nf.format(found.length)}</span>
          <span className="po-pages">
            {page > 1 ? <Link className="a-btn a-btn-ghost" href={companiesHref({ ...query, page: page - 1 })}>Previous</Link> : null}
            {Array.from({ length: pages }, (_, index) => index + 1).filter((n) => n === 1 || n === pages || Math.abs(n - page) <= 2).map((n) => (
              <Link key={n} className="po-page" aria-label={`Page ${n}`} aria-current={n === page ? "page" : undefined} href={companiesHref({ ...query, page: n })}>{n}</Link>
            ))}
            {page < pages ? <Link className="a-btn" href={companiesHref({ ...query, page: page + 1 })}>Next page</Link> : null}
          </span>
        </nav>
      ) : null}
      <p className="a-small ct-note">
        A dash means that we do not know the value yet. New jobs are counted by the date that the company posted them. We show a dash
        when a company put the same date on most of its jobs. Also available as <Link href="/api/v1/companies" className="a-link">JSON</Link>.
      </p>
    </main>
  );
}
