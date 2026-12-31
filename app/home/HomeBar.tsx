"use client";

import { GitHubMark } from "@/app/components/GitHubLink";
import { Logo } from "@/app/components/Logo";
import Link from "@/app/components/SiteLink";
import { useEffect, useRef, useState } from "react";
import type { TickerItem } from "@/lib/home/signal-feed";
import { REPO_URL, SHOW_GITHUB_LOGO } from "@/lib/open-source";
import { dayWord } from "@/lib/home/when";
import { HeroLogo } from "./HeroLogo";
import { useNow } from "./useNow";
import "./homebar.css";

const LINKS = [["/postings", "Jobs"], ["/#signals", "Signals"], ["/companies", "Companies"], ["/raises", "Raises"]];
const MENU_LINKS = [["/#postings", "New jobs today"], ...LINKS, ["/#old-jobs", "What to Look Out For"], ["/connect", "Connect your agent"]];

function Items({ items, served, copy }: { items: TickerItem[]; served: number; copy?: boolean }) {
  const now = useNow(served);
  return (
    <ul className="tk-list" aria-hidden={copy || undefined}>
      {items.map((item) => {
        const inner = <><HeroLogo domain={item.domain} name={item.company} size={18} /><b>{item.company}</b> <span>{item.text}</span> <time>{dayWord(item.at, now)}</time></>;
        const props = { className: `tk-item tk-${item.kind}`, tabIndex: copy ? -1 : undefined };
        return <li key={item.key}>{item.href.startsWith("http") ? <a {...props} href={item.href} target="_blank" rel="noreferrer">{inner}</a> : <Link {...props} href={item.href}>{inner}</Link>}</li>;
      })}
    </ul>
  );
}

/** The latest postings, people and raises. The button stops every moving part of the page. */
function RunningLine({ items, served }: { items: TickerItem[]; served: number }) {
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
        <div className="tk-track" style={{ animationDuration: `${items.length * 6}s` }}><Items items={items} served={served} /><Items items={items} served={served} copy /></div>
      </div>
    </section>
  );
}

/** One bar on every page: clear at the top of the page, glass when the page moves. */
export function HomeBar({ items, served }: { items: TickerItem[]; served: number }) {
  const [moved, setMoved] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const check = () => setMoved(window.scrollY > 24);
    check();
    window.addEventListener("scroll", check, { passive: true });
    return () => window.removeEventListener("scroll", check);
  }, []);
  // The phone menu closes when the person leaves it: a tap outside, Escape, one of its links, or a scroll of the page.
  useEffect(() => {
    const box = menu.current;
    if (!box) return;
    let start = window.scrollY;
    const close = () => { box.open = false; };
    const opened = () => { start = window.scrollY; };
    const outside = (event: Event) => { if (box.open && !box.contains(event.target as Node)) close(); };
    const key = (event: KeyboardEvent) => { if (box.open && event.key === "Escape") { close(); box.querySelector("summary")?.focus(); } };
    const link = (event: Event) => { if ((event.target as Element).closest("a")) close(); };
    const scroll = () => { if (box.open && Math.abs(window.scrollY - start) > 40) close(); };
    box.addEventListener("toggle", opened);
    box.addEventListener("click", link);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scroll, { passive: true });
    return () => {
      box.removeEventListener("toggle", opened);
      box.removeEventListener("click", link);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scroll);
    };
  }, []);
  return (
    <header className={moved ? "hb is-moved" : "hb"}>
      <div className="hb-bar">
        <Link href="/" className="hb-mark" aria-label="OH SHI home"><Logo glass /></Link>
        {items.length ? <RunningLine served={served} items={items} /> : <span className="tk" />}
        <nav className="hb-nav" aria-label="Primary navigation">{LINKS.map(([href, label]) => <Link key={href} href={href}>{label}</Link>)}</nav>
        {SHOW_GITHUB_LOGO ? <a className="hb-gh" href={REPO_URL} target="_blank" rel="noreferrer" aria-label="Open source on GitHub"><GitHubMark size={22} /></a> : null}
        <Link href="/connect" className="a-btn hb-cta">Connect your agent</Link>
        <details ref={menu} className="hb-menu">
          <summary>Menu</summary>
          <nav aria-label="Menu">{MENU_LINKS.map(([href, label]) => <Link key={href} href={href}>{label}</Link>)}</nav>
        </details>
      </div>
    </header>
  );
}
