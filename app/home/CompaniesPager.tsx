"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { companiesHref } from "@/lib/home/companies-table";
import type { CompanyListRow } from "@/lib/home/company-list";
import { Choice, Onward, Pages } from "./Filters";
import { HeroLogo } from "./HeroLogo";
import { useFit } from "./useFit";

const SORTS = [["", "New roles this week"], ["open", "Most open roles"], ["raised", "Latest raise"], ["name", "Name, A to Z"]] as const;
type Sort = (typeof SORTS)[number][0];

const month = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const compare: Record<Sort, (a: CompanyListRow, b: CompanyListRow) => number> = {
  "": (a, b) => b.fresh - a.fresh || b.open - a.open,
  open: (a, b) => b.open - a.open,
  raised: (a, b) => (b.raisedOn || "").localeCompare(a.raisedOn || ""),
  name: (a, b) => a.name.localeCompare(b.name),
};

export function CompaniesPager({ rows, stages, sectors }: { rows: CompanyListRow[]; stages: string[]; sectors: string[] }) {
  const [sector, setSector] = useState("");
  const [stage, setStage] = useState("");
  const [sort, setSort] = useState<Sort>("");
  const [wanted, setPage] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const PAGE = useFit(list, 66, 18, 3);
  const pick = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(0); };
  const found = rows.filter((row) => (!sector || row.sector === sector) && (!stage || row.round === stage)).sort(compare[sort]);
  const pages = Math.ceil(found.length / PAGE), page = Math.min(wanted, Math.max(0, pages - 1));
  // Only the choices that still find a company.
  const left = (names: string[], has: (row: CompanyListRow, name: string) => boolean) => names.filter((name) => rows.some((row) => has(row, name)));
  const options = (all: string, names: string[]) => [["", all], ...names.map((name) => [name, name] as const)] as const;
  return (
    <>
      <div className="ff" role="group" aria-label="Filter and sort the companies">
        <Choice label="Industry" value={sector} onChange={pick(setSector)} options={options("All industries", left(sectors, (row, name) => row.sector === name && (!stage || row.round === stage)))} />
        <Choice label="Stage" value={stage} onChange={pick(setStage)} options={options("All stages", left(stages, (row, name) => row.round === name && (!sector || row.sector === sector)))} />
        {sector || stage ? <><span className="ff-count" role="status">{found.length} {found.length === 1 ? "company" : "companies"}</span><button type="button" className="ff-clear" onClick={() => { setSector(""); setStage(""); setPage(0); }}>Clear</button></> : null}
        <div className="ff-sort"><span aria-hidden="true">Sort by</span><Choice label="Sort by" value={sort} onChange={pick((value: string) => setSort(value as Sort))} options={SORTS} /></div>
      </div>
      <ol className="cl-list" ref={list}>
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
      {stage ? <p className="ff-note">We know the stage of {rows.filter((row) => row.round).length} of {rows.length} companies.</p> : null}
      <Pages label="Pages of companies" page={page} pages={pages} go={setPage}>
        <Onward href={companiesHref({ sector, stage, hiring: true, sort: sort === "raised" || sort === "name" ? sort : sort === "open" ? "open" : "fresh" })}>{sector || stage ? `See these ${found.length} in the full table` : `See all ${rows.length} companies`}</Onward>
      </Pages>
    </>
  );
}
