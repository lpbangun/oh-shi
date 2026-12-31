"use client";

import { useEffect, useRef, useState } from "react";
import { HeroLogo } from "./HeroLogo";
import { Hint } from "./Hint";
import { PostView } from "./PostView";
import { shotSources, SitePicture } from "./SitePicture";

export type DeckItem = {
  key: string; company: string; domain: string; shot: string | null; unposted: boolean; /** What we know about the job board, and the posting of a listed role. */ tag: string; listed: string | null; says: string;
  person: string; title: string; handle: string; date: string; iso: string; why: string; post: string;
  network: "X" | "LinkedIn"; contact: { text: string; where: string; href: string };
};
const SIZE = 5, SMALL = 4, LOW = 3;
const WORD: Record<number, string> = { 3: "three", 4: "four", 5: "five" };

/** Four signals on a phone (three on a low one), five on wider screens. The first render uses 5 for the server; the phone CSS hides the fifth card until the script knows. */
function usePageSize() {
  const [size, setSize] = useState(SIZE);
  useEffect(() => {
    const phone = window.matchMedia("(max-width: 720px)"), low = window.matchMedia("(max-width: 720px) and (max-height: 619px)");
    const update = () => setSize(low.matches ? LOW : phone.matches ? SMALL : SIZE);
    update();
    phone.addEventListener("change", update);
    low.addEventListener("change", update);
    return () => { phone.removeEventListener("change", update); low.removeEventListener("change", update); };
  }, []);
  return size;
}

function Network({ name }: { name: DeckItem["network"] }) {
  return name === "X"
    ? <svg viewBox="0 0 24 24" width="17" height="17" aria-label="X" role="img"><path d="M18.2 2.3h3.3l-7.2 8.2 8.5 11.2h-6.7l-5.2-6.8-6 6.8H1.7l7.7-8.8L1.3 2.3h6.8l4.7 6.2zm-1.1 17.5h1.8L7 4.1H5.1z" /></svg>
    : <svg viewBox="0 0 24 24" width="18" height="18" aria-label="LinkedIn" role="img"><path d="M3 3h18v18H3zm3 7v8h2.6v-8zm1.3-4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM10.700 10v8h2.600v-4.200c0-1.200.6-1.800 1.500-1.800s1.300.7 1.300 1.900V18h2.600v-4.700c0-2.200-1.200-3.400-2.900-3.400-1.200 0-2 .6-2.500 1.300V10z" /></svg>;
}

/** Opens the post on this page. A click with a key, or before the script is ready, follows the link to the post. */
const here = (open: () => void) => (event: React.MouseEvent) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open();
};

/** The first card of the board is large, the other four are half as wide. */
const LEAD = "(max-width: 900px) 100vw, 50vw", SIDE = "25vw";

/** "See the post" covers the card, so a click on the picture and its arrow opens the post too. The button is a second, separate thing to do. */
function Face({ item, lead, onSee }: { item: DeckItem; lead: boolean; onSee: (item: DeckItem) => void }) {
  return (
    <div className="sg-face">
      <div className="sg-pic">
        <SitePicture src={item.shot} name={item.company} domain={item.domain} sizes={lead ? LEAD : SIDE} lazy />
        <span className="sg-go" aria-hidden="true"><b>See the post</b><svg viewBox="0 0 24 24"><path d="M7 17 17 7M8 7h9v9" /></svg></span>
      </div>
      <div className="sg-body">
        <p className="sg-co"><HeroLogo domain={item.domain} name={item.company} size={26} /><span>{item.company}</span>{item.listed
          ? <a className="sg-job" href={item.listed} target="_blank" rel="noreferrer" aria-label={`See the job posting of ${item.company}`}>Job posting</a>
          : item.tag ? <b className="sg-tag" data-short={item.tag.replace("on the job board", "posted")}>{item.tag}</b> : null}</p>
        <p className="sg-role">{item.says}</p>
        {item.why ? <p className="sg-why">{item.why}</p> : null}
        <div className="sg-foot">
          <p className="sg-by"><b>{item.person}</b>{item.title ? <span>, {item.title}</span> : null}<br /><time dateTime={item.iso}>{item.date}</time> <span className="sg-on">on {item.network}</span> <a className="sg-see" href={item.post} target="_blank" rel="noreferrer" aria-label={`See the post by ${item.person}`} onClick={here(() => onSee(item))}>See the post</a></p>
          <a className="sg-act" href={item.contact.href} target="_blank" rel="noreferrer"><Network name={item.network} /><span>{item.contact.text}<i>{item.contact.where}</i></span></a>
        </div>
      </div>
    </div>
  );
}

/** One place of the board. A new signal folds down over the old one, like the flaps of a departure board. */
function Slot({ item, lead, active, onActive, onSee }: { item: DeckItem; lead: boolean; active: boolean; onActive: (active: boolean) => void; onSee: (item: DeckItem) => void }) {
  const [shown, setShown] = useState(item);
  const [old, setOld] = useState<DeckItem | null>(null);
  if (item.key !== shown.key) { setOld(shown); setShown(item); }
  return (
    <li className="sg-card" data-on={active || undefined}
      onPointerMove={(event) => { if (event.pointerType === "mouse" && (event.movementX || event.movementY)) onActive(true); }}
      onPointerLeave={() => onActive(false)} onFocus={() => onActive(true)} onBlur={() => onActive(false)}>
      <Face item={shown} lead={lead} onSee={onSee} />
      {old ? (
        <div className="fl" key={shown.key} aria-hidden="true" inert>
          <div className="fl-rest"><Face item={old} lead={lead} onSee={onSee} /></div>
          <div className="fl-down"><Face item={old} lead={lead} onSee={onSee} /></div>
          <div className="fl-land" onAnimationEnd={(event) => { if (event.target === event.currentTarget) setOld(null); }}><Face item={shown} lead={lead} onSee={onSee} /></div>
        </div>
      ) : null}
    </li>
  );
}

/** The signals of one page. The last page starts again with the first signals, so all cards always turn. */
const pageOf = (page: number, count: number, size: number) => Array.from({ length: Math.min(size, count) }, (_, place) => (page * size + place) % count);

export function SignalsDeck({ items, summary, short }: { items: DeckItem[]; summary: string; short: string }) {
  const [page, setPage] = useState(0);
  const [turns, setTurns] = useState(0);
  const [paused, setPaused] = useState(false);
  const [seen, setSeen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [view, setView] = useState<DeckItem | null>(null);
  const size = usePageSize();
  const [lastSize, setLastSize] = useState(size);
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const fingers = useRef(0);
  const swiped = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLDialogElement>(null);
  const prev = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"prev" | "next" | null>(null);
  const idle = useRef(0);
  const pages = Math.ceil(items.length / size), more = pages > 1;

  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => setSeen(entry.isIntersecting), { threshold: 0.4 });
    if (box.current) watch.observe(box.current);
    return () => { watch.disconnect(); window.clearTimeout(idle.current); };
  }, []);
  // The next pictures load before their turn, so a flap never shows an empty place.
  useEffect(() => {
    if (!seen) return;
    pageOf((page + 1) % pages, items.length, size).forEach((index, slot) => {
      const { shot } = items[index];
      if (shot) Object.assign(new Image(), { sizes: slot ? SIDE : LEAD }, shotSources(shot));
    });
  }, [page, pages, items, seen, size]);
  if (size !== lastSize) {
    setLastSize(size);
    setPage(0);
  }

  /** A pointer that rests for 15 seconds does not stop the board. */
  function touch(slot: number, on: boolean) {
    window.clearTimeout(idle.current);
    setActive((now) => (on ? slot : now === slot ? null : now));
    if (on) idle.current = window.setTimeout(() => setActive(null), 15_000);
  }
  const go = (step: number, keepFocus = false) => {
    const target = (page + step + pages) % pages;
    if (keepFocus) {
      if (target === 0) focusAfter.current = "next";
      else if (target === pages - 1) focusAfter.current = "prev";
    }
    setPage(target); setTurns(turns + 1);
  };
  useEffect(() => {
    const which = focusAfter.current;
    if (!which) return;
    focusAfter.current = null;
    (which === "next" ? next : prev).current?.focus();
  }, [page]);
  const still = paused || !seen || active !== null || view !== null;
  const first = page * size + 1, last = Math.min(items.length, first + size - 1);

  return (
    <div className="sg" ref={box}>
      <header className="a-wrap sg-head">
        <h2 className="a-h2">Early signals <Hint label="What is an early signal?">A founder or an employee wrote in public that they are hiring. A card says &quot;Not on the job board&quot; only when we read the job board of the company and did not find the role. A card with no such mark means that the role is also listed, or that we could not check it. You can write to the person before you apply. Most posts do not state the pay.</Hint></h2>
        <p><span className="t-wide">{summary}</span><span className="t-phone">{short}</span></p>
        {more ? (
          <div className="sg-ctl" role="group" aria-label="Change the signals">
            <button ref={prev} type="button" onClick={() => go(-1, true)} disabled={page === 0} aria-label={`Previous ${WORD[size]} signals`}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>
            <span>{first === last ? first : `${first}–${last}`} of {items.length}</span>
            <button ref={next} type="button" onClick={() => go(1, true)} disabled={page === pages - 1} aria-label={`Next ${WORD[size]} signals`}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></button>
            <button type="button" className="sg-pause" onClick={() => setPaused(!paused)} aria-pressed={paused} aria-label={paused ? "Start the changes" : "Stop the changes"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={paused ? "M8 5l11 7-11 7z" : "M8 5v14M16 5v14"} /></svg></button>
            <button type="button" className="sg-all" onClick={() => all.current?.showModal()}>See all {items.length}</button>
          </div>
        ) : null}
      </header>
      <ul className={`sg-grid sg-${Math.min(size, items.length)}`}
        onPointerDown={(event) => {
          if (event.pointerType !== "touch") return;
          // A touch holds the board for 15 seconds, so that a person can read.
          touch(-1, true);
          swiped.current = 0;
          fingers.current += 1;
          swipe.current = fingers.current === 1 ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
        }}
        onPointerUp={(event) => {
          if (event.pointerType !== "touch") return;
          const start = swipe.current;
          swipe.current = null;
          fingers.current = Math.max(0, fingers.current - 1);
          if (!start || fingers.current !== 0 || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x, dy = event.clientY - start.y;
          if (Math.abs(dx) < 48 || Math.abs(dx) <= 1.5 * Math.abs(dy)) return;
          swiped.current = Date.now();
          go(dx < 0 ? 1 : -1);
        }}
        onPointerCancel={(event) => {
          if (event.pointerType !== "touch") return;
          swipe.current = null;
          fingers.current = Math.max(0, fingers.current - 1);
        }}
        onClickCapture={(event) => {
          if (swiped.current && Date.now() - swiped.current < 600) {
            event.preventDefault();
            event.stopPropagation();
          }
          swiped.current = 0;
        }}
      >
        {pageOf(page, items.length, size).map((index, slot) => <Slot key={slot} lead={!slot} item={items[index]} active={active === slot} onActive={(on) => touch(slot, on)} onSee={setView} />)}
      </ul>
      {more ? <i className="sg-time" key={turns} data-hold={still || undefined} onAnimationEnd={() => go(1)} aria-hidden="true" /> : null}
      <dialog className="sg-list" ref={all} aria-label="All early signals" onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
        <div>
          <header><h3>All {items.length} early signals</h3><button type="button" className="a-btn" onClick={() => all.current?.close()}>Close</button></header>
          <ul>
            {items.map((item) => (
              <li key={item.key}>
                <HeroLogo domain={item.domain} name={item.company} size={34} />
                <p><a href={item.post} target="_blank" rel="noreferrer" onClick={here(() => setView(item))}><b>{item.company}</b> {item.says}</a><span>{item.person}, {item.date}{item.why ? `, ${item.why.toLowerCase().replace(". ", ", ")}` : ""}{item.unposted ? `, ${item.tag.toLowerCase()}` : ""}{item.listed ? <>, <a className="sg-job" href={item.listed} target="_blank" rel="noreferrer" aria-label={`See the job posting of ${item.company}`}>job posting</a></> : null}</span></p>
                <a className="sg-act" href={item.contact.href} target="_blank" rel="noreferrer"><Network name={item.network} /><span>{item.contact.text}<i>{item.contact.where}</i></span></a>
              </li>
            ))}
          </ul>
          <p className="sg-remove">From public posts. <a href="/removal">Remove my post</a></p>
        </div>
      </dialog>
      <PostView item={view} onClose={() => setView(null)} />
    </div>
  );
}
