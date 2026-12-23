"use client";

import Link from "next/link";
import { Fragment, useRef, useState } from "react";
import { postingsHref } from "@/lib/home/postings-shared";
import { Choice, Pages } from "./Filters";
import { HeroLogo } from "./HeroLogo";

export type JobRole = { id: string; title: string; place: string; pay: string; when: string; iso: string; day: { number: string; month: string; word: string }; family: string; remote: boolean; countries: string };
export type JobCompany = { slug: string; company: string; domain: string; stage: string; roles: JobRole[] };
const PAGE = 8;
const PLACES = [["", "Any place"], ["us", "United States"], ["ca", "Canada"], ["remote", "Remote"]] as const;
const n = (value: number) => value.toLocaleString("en-US");

/** One row for each company. A filter keeps the roles that match, so the row shows the newest one of them. */
export function NewJobsPager({ companies, families }: { companies: JobCompany[]; families: string[] }) {
  const [family, setFamily] = useState("");
  const [place, setPlace] = useState("");
  const [pay, setPay] = useState(false);
  const [page, setPage] = useState(0);
  const top = useRef<HTMLUListElement>(null);
  const active = Boolean(family || place || pay);
  const rows = companies.map((row) => ({ ...row, roles: row.roles.filter((role) =>
    (!family || role.family === family) && (!pay || role.pay) && (!place || (place === "remote" ? role.remote : role.countries.includes(place)))) }))
    .filter((row) => row.roles.length).sort((a, b) => b.roles[0].iso.localeCompare(a.roles[0].iso));
  const count = rows.reduce((sum, row) => sum + row.roles.length, 0);
  const pick = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(0); };
  function go(next: number) {
    setPage(next);
    const box = top.current?.getBoundingClientRect();
    if (box && box.top < 0) top.current?.scrollIntoView({ block: "start" });
  }
  const shown = rows.slice(page * PAGE, (page + 1) * PAGE);
  return (
    <>
      <div className="ff" role="group" aria-label="Filter the new jobs">
        <Choice label="Kind of work" value={family} onChange={pick(setFamily)} options={[["", "All work"], ...families.map((name) => [name, name] as const)]} />
        <Choice label="Place" value={place} onChange={pick(setPlace)} options={PLACES} />
        <button type="button" className="ff-toggle" aria-pressed={pay} onClick={() => pick(setPay)(!pay)}>Shows pay</button>
        {active ? <><span className="ff-count" role="status">{n(count)} {count === 1 ? "role" : "roles"} at {n(rows.length)} {rows.length === 1 ? "company" : "companies"}</span><button type="button" className="ff-clear" onClick={() => { setFamily(""); setPlace(""); setPay(false); setPage(0); }}>Clear</button></> : null}
      </div>
      <ul className="nj-list" ref={top}>
        {shown.map(({ roles: [role, ...rest], ...row }, index) => (
          <Fragment key={row.slug}>
            {role.day.number !== shown[index - 1]?.roles[0].day.number ? <li className="nj-day"><b>{role.day.number}</b><span>{role.day.month} <br />{role.day.word}</span></li> : null}
            <li className="nj-card">
              <HeroLogo domain={row.domain} name={row.company} size={44} />
              <div className="nj-main">
                <p className="nj-co"><Link href={`/company/${row.slug}`}>{row.company}</Link>{row.stage ? <span>{row.stage}</span> : null}</p>
                <Link className="nj-title" href={`/job/${role.id}`}>{role.title}</Link>
              </div>
              <p className="nj-sub"><span>{role.place}</span>{role.pay ? <span>{role.pay}</span> : null}</p>
              <div className="nj-side">
                <time dateTime={role.iso}>{role.when}</time>
                {rest.length ? <Link href={`/company/${row.slug}`} aria-label={`${rest.length} more new ${rest.length === 1 ? "role" : "roles"} at ${row.company}`}>{rest.length} more</Link> : null}
              </div>
            </li>
          </Fragment>
        ))}
      </ul>
      {rows.length ? null : <p className="ff-none">No company posted a role like this in the last 7 days.</p>}
      <Pages label="Pages of new jobs" page={page} pages={Math.ceil(rows.length / PAGE)} go={go}>
        <Link href={postingsHref({ family, country: place === "remote" ? "" : place, remote: place === "remote", pay })} className="a-link nj-all">{active ? "See all open jobs like this" : "See all open jobs"}</Link>
      </Pages>
    </>
  );
}
