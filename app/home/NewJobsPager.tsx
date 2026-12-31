"use client";

import Link from "@/app/components/SiteLink";
import { Fragment, useRef, useState } from "react";
import type { FirstJobs, JobCompany, JobRole } from "@/lib/home/home-lists";
import { postingsHref } from "@/lib/home/postings-shared";
import { placeCountry } from "@/lib/places";
import { Choice, Onward, Pages } from "./Filters";
import { HeroLogo } from "./HeroLogo";
import { ago, nearDay } from "@/lib/home/when";
import { useFit } from "./useFit";
import { useFullList } from "./useFullList";
import { useNow } from "./useNow";

const PLACES = [["", "Any place"], ["us", "United States"], ["ca", "Canada"], ["remote", "Remote"]] as const;
const PAYS = [["", "Any pay"], ["1", "Pay is stated"], ["100", "$100K or more"], ["150", "$150K or more"], ["200", "$200K or more"], ["250", "$250K or more"]] as const;
const n = (value: number) => value.toLocaleString("en-US");
const count = <T,>(items: T[]) => { const all = new Map<T, number>(); for (const item of items) all.set(item, (all.get(item) || 0) + 1); return all; };

/** One row for each company. A filter keeps the roles that match, so the row shows the newest one of them. */
export function NewJobsPager({ first, open }: { first: FirstJobs; open: number }) {
  const [day, setDay] = useState("");
  const [family, setFamily] = useState("");
  const [place, setPlace] = useState("");
  const [city, setCity] = useState("");
  const [pay, setPay] = useState("");
  const [keep, setKeep] = useState(false);
  const [wanted, setPage] = useState(0);
  const top = useRef<HTMLUListElement>(null);
  const now = useNow(first.served);
  const word = (day: JobRole["day"]) => nearDay(day.key, now) || day.word;
  const PAGE = useFit(top, 74, 8, 1, 78);
  const { list, failed, load } = useFullList<JobCompany>("jobs", top);
  const companies = list ?? [];
  const active = Boolean(day || family || place || pay);
  const pick = (set: (value: string) => void) => (value: string) => { load(); set(value); setPage(0); };
  const reset = () => { setDay(""); setFamily(""); setPlace(""); setCity(""); setPay(""); setKeep(false); setPage(0); };

  const all = companies.flatMap((row) => row.roles);
  const inPlace = (role: JobRole) => !place || (place === "remote" ? role.remote : role.countries.split(",").includes(place));
  const others = (role: JobRole) => (!day || role.day.key === day) && (!family || role.family === family) && inPlace(role) && (!city || role.cities.includes(city));
  const paid = (role: JobRole) => !pay || (role.top !== null && role.top >= Number(pay) * (pay === "1" ? 1 : 1_000)) || (keep && !role.pay);
  const matches = companies.map((row) => ({ ...row, roles: row.roles.filter((role) => others(role) && paid(role)) }))
    .filter((row) => row.roles.length).sort((a, b) => b.roles[0].iso.localeCompare(a.roles[0].iso));
  // Until the full list is here, the rows that came with the page stay.
  const rows: FirstJobs["rows"] = list ? matches.map(({ roles: [role, ...rest], ...company }) => ({ company, role, more: rest.length })) : first.rows;
  const found = rows.reduce((sum, row) => sum + 1 + row.more, 0);
  const noPay = pay ? all.filter((role) => others(role) && !role.pay).length : 0;

  const cities = place === "us" || place === "ca" ? [...count(all.filter(inPlace).flatMap((role) => role.cities.filter((name) => placeCountry(name) === place)))].sort((a, b) => b[1] - a[1]) : [];

  const pages = Math.ceil((list ? rows.length : first.total) / PAGE), page = !list ? 0 : Math.min(wanted, Math.max(0, pages - 1));
  function go(next: number) {
    load();
    setPage(next);
    const box = top.current?.getBoundingClientRect();
    if (box && box.top < 0) top.current?.scrollIntoView({ block: "start" });
  }
  const shown = rows.slice(page * PAGE, (page + 1) * PAGE);
  return (
    <>
      <div className="ff" role="group" aria-label="Filter the new jobs">
        <Choice label="Day" value={day} onChange={pick(setDay)} options={[["", "Newest, last 7 days"], ...first.days.map(({ day: one, roles }) => [one.key, `${word(one)}, ${one.number} ${one.month} (${roles})`] as const)]} />
        <Link className="ff-full" href="/postings">All filters</Link>
        <Choice label="Place" value={place} onChange={(value) => { load(); setPlace(value); setCity(""); setPage(0); }} options={PLACES} />
        {cities.length ? <Choice label="City" value={city} onChange={pick(setCity)} options={[["", place === "ca" ? "All of Canada" : "All cities"], ...cities.map(([name, roles]) => [name, `${name} (${roles})`] as const)]} /> : null}
        <Choice label="Kind of work" value={family} onChange={pick(setFamily)} options={[["", "All work"], ...first.families.map((name) => [name, name] as const)]} />
        <Choice label="Pay for one year" value={pay} onChange={pick(setPay)} options={PAYS} />
        {failed ? <span className="ff-count" role="status">The full list did not load. <button type="button" className="ff-clear" onClick={load}>Try again</button></span> : null}
        {active ? <>{list ? <span className="ff-count" role="status">{n(found)} {found === 1 ? "role" : "roles"}</span> : null}<button type="button" className="ff-clear" onClick={reset}>Clear</button></> : null}
        {noPay ? <button type="button" className="ff-nopay" aria-pressed={keep} onClick={() => { setKeep(!keep); setPage(0); }}>{keep ? `Hide the ${n(noPay)} that do not state pay` : `${n(noPay)} more do not state pay. Show them too`}</button> : null}
      </div>
      <ul className="nj-list" ref={top} aria-busy={active && !list && !failed ? true : undefined}>
        {shown.map(({ company: row, role, more }, index) => (
          <Fragment key={row.slug}>
            {role.day.key !== shown[index - 1]?.role.day.key ? <li className="nj-day"><b>{role.day.number}</b><span>{role.day.month}<i>, </i><br />{word(role.day)}</span></li> : null}
            <li className="nj-card">
              <HeroLogo domain={row.domain} name={row.company} size={44} />
              <div className="nj-main">
                <p className="nj-co"><Link href={`/company/${row.slug}`}>{row.company}</Link>{row.stage ? <span>{row.stage}</span> : null}</p>
                <Link className="nj-title" href={`/job/${role.id}`}>{role.title}</Link>
              </div>
              <p className="nj-sub"><span>{city && role.cities.includes(city) ? city : role.place}</span><span>{role.pay || "Pay not stated"}</span></p>
              <div className="nj-side">
                <time dateTime={role.iso}>{ago(role.iso, now)}</time>
                {more ? <Link href={`/company/${row.slug}`} aria-label={`${more} more new ${more === 1 ? "role" : "roles"} at ${row.company}`}>{more} more</Link> : null}
              </div>
            </li>
          </Fragment>
        ))}
        {rows.length ? null : <li className="ff-none">No company posted a role like this in the last 7 days.</li>}
      </ul>
      <Pages label="Pages of new jobs" page={page} pages={pages} go={go}>
        <Onward href={postingsHref({ family, location: city, country: place === "remote" ? "" : place, remote: place === "remote", pay: pay === "1", minPay: Number(pay) > 1 ? pay : "", sort: Number(pay) > 1 ? "comp_high" : "posted" })}>{family || place || pay ? "See all open jobs like this" : `See all ${open ? n(open) : ""} open jobs`}</Onward>
      </Pages>
    </>
  );
}
