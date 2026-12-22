"use client";

import Link from "next/link";
import { useState } from "react";
import type { CompanyListRow } from "@/lib/home/company-list";
import { HeroLogo } from "./HeroLogo";

const PAGE = 12;

export function CompaniesPager({ rows }: { rows: CompanyListRow[] }) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(rows.length / PAGE);
  return (
    <>
      <ol className="cl-list">
        {rows.slice(page * PAGE, (page + 1) * PAGE).map((row) => (
          <li key={row.slug}>
            <Link className="cl-row" href={`/company/${row.slug}`}>
              <HeroLogo domain={row.domain} name={row.name} size={32} />
              <span className="cl-name"><b>{row.name}</b>{row.stage ? <span>{row.stage}</span> : null}</span>
              {row.fresh ? <span className="cl-new">{row.fresh} new</span> : <span />}
              <span className="cl-open">{row.open} open</span>
            </Link>
          </li>
        ))}
      </ol>
      <nav className="nj-nav" aria-label="Pages of companies">
        <button type="button" className="a-btn a-btn-ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <button type="button" className="a-btn" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>Next page</button>
      </nav>
    </>
  );
}
