"use client";

import Link from "next/link";
import { Fragment, useRef, useState } from "react";
import { HeroLogo } from "./HeroLogo";

export type JobCard = { slug: string; company: string; domain: string; stage: string; id: string; title: string; place: string; pay: string; when: string; iso: string; day: { number: string; month: string; word: string }; more: number };
const PAGE = 8;

export function NewJobsPager({ cards }: { cards: JobCard[] }) {
  const [page, setPage] = useState(0);
  const top = useRef<HTMLUListElement>(null);
  const pages = Math.ceil(cards.length / PAGE);
  function go(next: number) {
    setPage(next);
    const box = top.current?.getBoundingClientRect();
    if (box && box.top < 0) top.current?.scrollIntoView({ block: "start" });
  }
  return (
    <>
      <ul className="nj-list" ref={top}>
        {cards.slice(page * PAGE, (page + 1) * PAGE).map((card, index, shown) => (
          <Fragment key={card.slug}>
          {card.day.number !== shown[index - 1]?.day.number ? <li className="nj-day"><b>{card.day.number}</b><span>{card.day.month} <br />{card.day.word}</span></li> : null}
          <li className="nj-card">
            <HeroLogo domain={card.domain} name={card.company} size={44} />
            <div className="nj-main">
              <p className="nj-co"><Link href={`/company/${card.slug}`}>{card.company}</Link>{card.stage ? <span>{card.stage}</span> : null}</p>
              <Link className="nj-title" href={`/job/${card.id}`}>{card.title}</Link>
            </div>
            <p className="nj-sub"><span>{card.place}</span>{card.pay ? <span>{card.pay}</span> : null}</p>
            <div className="nj-side">
              <time dateTime={card.iso}>{card.when}</time>
              {card.more ? <Link href={`/company/${card.slug}`} aria-label={`${card.more} more new ${card.more === 1 ? "role" : "roles"} at ${card.company}`}>{card.more} more</Link> : null}
            </div>
          </li>
          </Fragment>
        ))}
      </ul>
      <nav className="nj-nav" aria-label="Pages of new jobs">
        <button type="button" className="a-btn a-btn-ghost" disabled={page === 0} onClick={() => go(page - 1)}>Previous</button>
        <span className="nj-pages">
          {Array.from({ length: pages }, (_, index) => <button type="button" key={index} aria-label={`Page ${index + 1}`} aria-current={index === page ? "page" : undefined} onClick={() => go(index)}>{index + 1}</button>)}
        </span>
        <button type="button" className="a-btn" disabled={page === pages - 1} onClick={() => go(page + 1)}>Next page</button>
        <Link href="/postings" className="a-link nj-all">See all open jobs</Link>
      </nav>
    </>
  );
}
