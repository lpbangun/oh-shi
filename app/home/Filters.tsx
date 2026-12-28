"use client";

import Link from "@/app/components/SiteLink";
import "./filters.css";

/** A short row of choices above a list. One look for jobs and companies. */
export function Choice({ label, value, options, onChange }: { label: string; value: string; options: ReadonlyArray<readonly [string, string]>; onChange: (value: string) => void }) {
  return (
    <span className={value ? "ff-choice is-set" : "ff-choice"}>
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </span>
  );
}

/** The way out of a section: large, dark, with an arrow. */
export function Onward({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} className="nj-all">{children}<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 12h15M13 5.500l6.500 6.500-6.500 6.500" /></svg></Link>;
}

export function Pages({ label, page, pages, go, children }: { label: string; page: number; pages: number; go: (page: number) => void; children?: React.ReactNode }) {
  return (
    <nav className="nj-nav" aria-label={label}>
      {pages > 1 ? (
        <>
          <button type="button" className="a-btn a-btn-ghost" disabled={page === 0} onClick={() => go(page - 1)}>Previous</button>
          <span className="nj-pages">
            {Array.from({ length: pages }, (_, index) => index).filter((index) => index === 0 || index === pages - 1 || Math.abs(index - page) < 3).map((index, at, shown) => (
              <span key={index}>{at && index - shown[at - 1] > 1 ? <i aria-hidden="true">…</i> : null}<button type="button" aria-label={`Page ${index + 1}`} aria-current={index === page ? "page" : undefined} onClick={() => go(index)}>{index + 1}</button></span>
            ))}
          </span>
          <button type="button" className="a-btn" disabled={page === pages - 1} onClick={() => go(page + 1)}>Next page</button>
        </>
      ) : null}
      {children}
    </nav>
  );
}
