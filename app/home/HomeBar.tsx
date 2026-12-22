"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { TickerItem } from "@/lib/home/signal-feed";
import { HeroLogo } from "./HeroLogo";
import "./homebar.css";

const LINKS = [["/postings", "Jobs"], ["/#signals", "Signals"], ["/#companies", "Companies"], ["/raises", "Raises"]];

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
function RunningLine({ items }: { items: TickerItem[] }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-still", paused);
    return () => { document.documentElement.removeAttribute("data-still"); };
  }, [paused]);
  return (
    <section className="tk" aria-label="Latest updates">
      <button type="button" className="tk-pause" aria-pressed={paused} aria-label={paused ? "Start the moving parts of the page" : "Stop the moving parts of the page"} onClick={() => setPaused(!paused)}>
        <svg viewBox="0 0 10 10" width="11" height="11" aria-hidden="true"><path className="tk-stop" d="M1.5 1h2.5v8H1.5zM6 1h2.5v8H6z" /><path className="tk-go" d="M2 1l7 4-7 4z" /></svg>
      </button>
      <div className="tk-view">
        <div className="tk-track" style={{ animationDuration: `${items.length * 6}s` }}><Items items={items} /><Items items={items} copy /></div>
      </div>
    </section>
  );
}

/** The home page bar. "split": the running line is its own strip above the bar. "joined": it runs inside the bar. */
export function HomeBar({ items, joined }: { items: TickerItem[]; joined: boolean }) {
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    const check = () => setMoved(window.scrollY > 24);
    check();
    window.addEventListener("scroll", check, { passive: true });
    return () => window.removeEventListener("scroll", check);
  }, []);
  const line = items.length ? <RunningLine items={items} /> : null;
  return (
    <header className={`hb ${joined ? "hb-joined" : "hb-split"}${moved ? " is-moved" : ""}`}>
      {joined ? null : line}
      <div className="hb-bar">
        <Link href="/" className="a-wordmark hb-mark" aria-label="OH SHI home">OH SHI</Link>
        {joined ? line : null}
        <nav className="hb-nav" aria-label="Primary navigation">{LINKS.map(([href, label]) => <Link key={href} href={href}>{label}</Link>)}</nav>
        <Link href="/connect" className="a-btn hb-cta">Connect your agent</Link>
        <details className="hb-menu">
          <summary>Menu</summary>
          <nav aria-label="Menu">{[...LINKS, ["/connect", "Connect your agent"]].map(([href, label]) => <Link key={href} href={href}>{label}</Link>)}</nav>
        </details>
      </div>
    </header>
  );
}
