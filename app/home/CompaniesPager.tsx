"use client";

import Link from "@/app/components/SiteLink";
import { useRef, useState } from "react";
import { companiesHref } from "@/lib/home/companies-table";
import type { CompanyListRow } from "@/lib/home/company-list";
import type { FirstCompanies } from "@/lib/home/home-lists";
import { Choice, Onward, Pages } from "./Filters";
import { HeroLogo } from "./HeroLogo";
import { useFit } from "./useFit";
import { useFullList } from "./useFullList";

const SORTS = [["", "New roles this week"], ["open", "Most open roles"], ["raised", "Latest raise"], ["name", "Name, A to Z"]] as const;
type Sort = (typeof SORTS)[number][0];

const month = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const compare: Record<Sort, (a: CompanyListRow, b: CompanyListRow) => number> = {
  "": (a, b) => b.fresh - a.fresh || b.open - a.open,
  open: (a, b) => b.open - a.open,
  raised: (a, b) => (b.raisedOn || "").localeCompare(a.raisedOn || ""),
  name: (a, b) => a.name.localeCompare(b.name),
};

export function CompaniesPager({ first }: { first: FirstCompanies }) {
  const [sector, setSector] = useState("");
  const [stage, setStage] = useState("");
  const [sort, setSort] = useState<Sort>("");
  const [wanted, setPage] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const PAGE = useFit(list, 66, 18, 3, 54);
  const { list: full, failed, load } = useFullList<CompanyListRow>("companies", list);
  const pick = <T,>(set: (value: T) => void) => (value: T) => { load(); set(value); setPage(0); };
  // Until the full list is here, the rows that came with the page stay.
  const rows = full ?? first.rows;
  const found = !full ? rows : rows.filter((row) => (!sector || row.sector === sector) && (!stage || row.round === stage)).sort(compare[sort]);
  const pages = Math.ceil((full ? found.length : first.total) / PAGE), page = !full ? 0 : Math.min(wanted, Math.max(0, pages - 1));
  // Only the choices that still find a company.
  const left = (names: string[], has: (row: CompanyListRow, name: string) => boolean) => !full ? names : names.filter((name) => rows.some((row) => has(row, name)));
  const options = (all: string, names: string[]) => [["", all], ...names.map((name) => [name, name] as const)] as const;
  return (
    <>
      <div className="ff" role="group" aria-label="Filter and sort the companies">
        <Choice label="Industry" value={sector} onChange={pick(setSector)} options={options("All industries", left(first.sectors, (row, name) => row.sector === name && (!stage || row.round === stage)))} />
        <Choice label="Stage" value={stage} onChange={pick(setStage)} options={options("All stages", left(first.stages, (row, name) => row.round === name && (!sector || row.sector === sector)))} />
        {failed ? <span className="ff-count" role="status">The full list did not load. <button type="button" className="ff-clear" onClick={load}>Try again</button></span> : null}
        {sector || stage ? <>{full ? <span className="ff-count" role="status">{found.length} {found.length === 1 ? "company" : "companies"}</span> : null}<button type="button" className="ff-clear" onClick={() => { setSector(""); setStage(""); setPage(0); }}>Clear</button></> : null}
        <div className="ff-sort"><span aria-hidden="true">Sort by</span><Choice label="Sort by" value={sort} onChange={pick((value: string) => setSort(value as Sort))} options={SORTS} /></div>
      </div>
      <ol className="cl-list" ref={list} aria-busy={(sector || stage || sort) && !full && !failed ? true : undefined}>
        {found.slice(page * PAGE, (page + 1) * PAGE).map((row) => (
          <li key={row.slug}>
            <Link className="cl-row" href={`/company/${row.slug}`}>
              <HeroLogo domain={row.domain} name={row.name} size={32} />
              <span className="cl-name"><b>{row.name}</b><span>{[row.round, sort === "raised" && row.raisedOn ? month(row.raisedOn) : row.sector].filter(Boolean).join(", ") || "Stage not known"}</span></span>
              {row.fresh ? <span className="cl-new">{row.fresh} new</span> : <span />}
              <span className="cl-open">{row.open} open</span>
            </Link>
          </li>
        ))}
      </ol>
      {stage && full ? <p className="ff-note">We know the stage of {rows.filter((row) => row.round).length} of {rows.length} companies.</p> : null}
      <Pages label="Pages of companies" page={page} pages={pages} go={(next) => { load(); setPage(next); }}>
        <Onward href={companiesHref({ sector, stage, hiring: true, sort: sort === "raised" || sort === "name" ? sort : sort === "open" ? "open" : "fresh" })}>{full && (sector || stage) ? `See these ${found.length} in the full table` : `See all ${first.total} companies`}</Onward>
      </Pages>
    </>
  );
}
