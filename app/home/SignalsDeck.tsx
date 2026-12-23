"use client";

import { useEffect, useRef, useState } from "react";
import { HeroLogo } from "./HeroLogo";
import { Hint } from "./Hint";

export type DeckItem = {
  key: string; company: string; domain: string; shot: string | null; /** Says how many of the roles no job board shows. */ tag: string; says: string;
  person: string; title: string; handle: string; date: string; iso: string; words: string; post: string;
  network: "X" | "LinkedIn"; contact: { text: string; where: string; href: string };
};
type Deal = { slots: number[]; queue: number[]; turn: number; step: number };
const SLOTS = 5;

const deal = (count: number): Deal => {
  const all = Array.from({ length: count }, (_, index) => index);
  return { slots: all.slice(0, SLOTS), queue: all.slice(SLOTS), turn: 1, step: 0 };
};
/** A small card moves to the large place, and the next signal takes the small place. A card that a person reads stays. */
function forward({ slots, queue, turn, step }: Deal, busy: number | null): Deal {
  if (slots.length < 2) return { slots, queue, turn, step };
  const from = turn === busy ? (turn % (slots.length - 1)) + 1 : turn;
  const next = [...queue, slots[0]], up = [...slots];
  up[0] = slots[from];
  up[from] = next.shift()!;
  return { slots: up, queue: next, turn: (from % (slots.length - 1)) + 1, step: step + 1 };
}

function Network({ name }: { name: DeckItem["network"] }) {
  return name === "X"
    ? <svg viewBox="0 0 24 24" width="17" height="17" aria-label="X" role="img"><path d="M18.2 2.3h3.3l-7.2 8.2 8.5 11.2h-6.7l-5.2-6.8-6 6.8H1.7l7.7-8.8L1.3 2.3h6.8l4.7 6.2zm-1.1 17.5h1.8L7 4.1H5.1z" /></svg>
    : <svg viewBox="0 0 24 24" width="18" height="18" aria-label="LinkedIn" role="img"><path d="M3 3h18v18H3zm3 7v8h2.6v-8zm1.3-4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM10.700 10v8h2.600v-4.200c0-1.200.6-1.800 1.500-1.800s1.300.7 1.300 1.900V18h2.600v-4.700c0-2.200-1.200-3.400-2.900-3.400-1.200 0-2 .6-2.500 1.300V10z" /></svg>;
}

/** The title opens the post, and it covers the card. The button is a second, separate thing to do. */
function Face({ item }: { item: DeckItem }) {
  return (
    <div className="sg-face">
      <div className="sg-pic">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {item.shot ? <img src={item.shot} alt="" width={1600} height={1000} decoding="async" /> : <span className="sg-none" aria-hidden="true">{item.company}</span>}
        <div className="sg-post">
          <p className="sg-post-head"><b>{item.person}</b>{item.network === "X" ? <span>@{item.handle}</span> : null}<Network name={item.network} /></p>
          {item.words ? <p className="sg-words">{item.words}</p> : null}
        </div>
      </div>
      <div className="sg-body">
        <p className="sg-co"><HeroLogo domain={item.domain} name={item.company} size={26} /><span>{item.company}</span>{item.tag ? <b className="sg-tag" data-short={item.tag.replace("on the job board", "posted")}>{item.tag}</b> : null}</p>
        <a className="sg-role" href={item.post} target="_blank" rel="noreferrer">{item.says}</a>
        {item.words ? <p className="sg-quote" aria-hidden="true">{item.words}</p> : null}
        <div className="sg-foot">
          <p className="sg-by"><b>{item.person}</b>{item.title ? <span>, {item.title}</span> : null}<br /><time dateTime={item.iso}>{item.date}</time> on {item.network}</p>
          <a className="sg-act" href={item.contact.href} target="_blank" rel="noreferrer"><Network name={item.network} /><span>{item.contact.text}<i>{item.contact.where}</i></span></a>
        </div>
      </div>
    </div>
  );
}

/** One place of the board. A new signal folds down over the old one, like the flaps of a departure board. */
function Slot({ item, active, onActive }: { item: DeckItem; active: boolean; onActive: (active: boolean) => void }) {
  const [shown, setShown] = useState(item);
  const [old, setOld] = useState<DeckItem | null>(null);
  if (item.key !== shown.key) { setOld(shown); setShown(item); }
  return (
    <li className="sg-card" data-on={active || undefined}
      onPointerMove={(event) => { if (event.pointerType === "mouse" && (event.movementX || event.movementY)) onActive(true); }}
      onPointerLeave={() => onActive(false)} onFocus={() => onActive(true)} onBlur={() => onActive(false)}>
      <Face item={shown} />
      {old ? (
        <div className="fl" key={shown.key} aria-hidden="true" inert>
          <div className="fl-rest"><Face item={old} /></div>
          <div className="fl-down"><Face item={old} /></div>
          <div className="fl-land" onAnimationEnd={(event) => { if (event.target === event.currentTarget) setOld(null); }}><Face item={shown} /></div>
        </div>
      ) : null}
    </li>
  );
}

export function SignalsDeck({ items, summary, removeUrl }: { items: DeckItem[]; summary: string; removeUrl: string }) {
  const [state, setState] = useState(() => deal(items.length));
  const [past, setPast] = useState<Deal[]>([]);
  const [paused, setPaused] = useState(false);
  const [seen, setSeen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLDialogElement>(null);
  const idle = useRef(0);
  const more = items.length > 1;

  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => setSeen(entry.isIntersecting), { threshold: 0.4 });
    if (box.current) watch.observe(box.current);
    return () => { watch.disconnect(); window.clearTimeout(idle.current); };
  }, []);
  // The next pictures load before their turn, so a flap never shows an empty place.
  useEffect(() => {
    for (const index of state.queue.slice(0, 2)) if (items[index].shot) new Image().src = items[index].shot!;
  }, [state.queue, items]);

  /** A pointer that rests for 15 seconds does not stop the board. */
  function touch(slot: number, on: boolean) {
    window.clearTimeout(idle.current);
    setActive((now) => (on ? slot : now === slot ? null : now));
    if (on) idle.current = window.setTimeout(() => setActive(null), 15_000);
  }
  const next = () => { setPast((list) => [...list.slice(-40), state]); setState(forward(state, active)); };
  const back = () => { const last = past.at(-1); if (last) { setState(last); setPast(past.slice(0, -1)); } };
  const still = paused || !seen || active === 0;

  return (
    <div className="sg" ref={box}>
      <header className="a-wrap sg-head">
        <h2 className="a-h2">Early signals <Hint label="What is an early signal?">A founder or an employee wrote in public that they are hiring. Some of these roles are not on the job board of the company, and the card says so. You can write to the person before you apply. Most posts do not state the pay.</Hint></h2>
        <p>{summary}</p>
        {more ? (
          <div className="sg-ctl" role="group" aria-label="Change the signals">
            <button type="button" onClick={back} disabled={!past.length} aria-label="Previous signal"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>
            <span>{(state.step % items.length) + 1} of {items.length}</span>
            <button type="button" onClick={next} aria-label="Next signal"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></button>
            <button type="button" className="sg-pause" onClick={() => setPaused(!paused)} aria-pressed={paused} aria-label={paused ? "Start the changes" : "Stop the changes"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={paused ? "M8 5l11 7-11 7z" : "M8 5v14M16 5v14"} /></svg></button>
            <button type="button" className="sg-all" onClick={() => all.current?.showModal()}>See all {items.length}</button>
          </div>
        ) : null}
      </header>
      <ul className={`sg-grid sg-${state.slots.length}`}>
        {state.slots.map((index, slot) => <Slot key={slot} item={items[index]} active={active === slot} onActive={(on) => touch(slot, on)} />)}
      </ul>
      {more ? <i className="sg-time" key={state.step} data-hold={still || undefined} onAnimationEnd={next} aria-hidden="true" /> : null}
      <dialog className="sg-list" ref={all} aria-label="All early signals" onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
        <div>
          <header><h3>All {items.length} early signals</h3><button type="button" className="a-btn" onClick={() => all.current?.close()}>Close</button></header>
          <ul>
            {items.map((item) => (
              <li key={item.key}>
                <HeroLogo domain={item.domain} name={item.company} size={34} />
                <p><a href={item.post} target="_blank" rel="noreferrer"><b>{item.company}</b> {item.says}</a><span>{item.person}, {item.date}{item.tag ? `, ${item.tag.toLowerCase()}` : ""}</span></p>
                <a className="sg-act" href={item.contact.href} target="_blank" rel="noreferrer"><Network name={item.network} /><span>{item.contact.text}<i>{item.contact.where}</i></span></a>
              </li>
            ))}
          </ul>
          <p className="sg-remove">From public posts. <a href={removeUrl} target="_blank" rel="noreferrer">Remove my post</a></p>
        </div>
      </dialog>
    </div>
  );
}
