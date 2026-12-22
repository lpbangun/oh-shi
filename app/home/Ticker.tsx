"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { TickerItem } from "@/lib/home/signal-feed";
import { HeroLogo } from "./HeroLogo";
import "./ticker.css";

function Items({ items, copy }: { items: TickerItem[]; copy?: boolean }) {
  return (
    <ul className="tk-list" aria-hidden={copy || undefined}>
      {items.map((item) => {
        const inner = <><HeroLogo domain={item.domain} name={item.company} size={18} /><b>{item.company}</b> <span>{item.text}</span> <time>{item.when}</time></>;
        const props = { className: `tk-item tk-${item.kind}`, tabIndex: copy ? -1 : undefined };
        return <li key={item.key}>{item.href.startsWith("http") ? <a {...props} href={item.href} target="_blank" rel="noreferrer">{inner}</a> : <Link {...props} href={item.href}>{inner}</Link>}</li>;
      })}
    </ul>
  );
}

/** The latest postings, people and raises. The button stops every moving part of the page. */
export function Ticker({ items }: { items: TickerItem[] }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-still", paused);
    return () => { document.documentElement.removeAttribute("data-still"); };
  }, [paused]);
  return (
    <section className="tk" aria-label="Latest updates">
      <button type="button" className="tk-pause" aria-pressed={paused} onClick={() => setPaused(!paused)}>
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">{paused ? <path d="M2 1l7 4-7 4z" /> : <path d="M1.5 1h2.5v8H1.5zM6 1h2.5v8H6z" />}</svg>
        {paused ? "Play" : "Pause"}
      </button>
      <div className="tk-view">
        <div className="tk-track" style={{ animationDuration: `${items.length * 6}s` }}><Items items={items} /><Items items={items} copy /></div>
      </div>
    </section>
  );
}
