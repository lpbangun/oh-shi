"use client";

import { useEffect, useRef, useState } from "react";
import { dayText } from "@/lib/home/day-month";
import type { Example, ListName, LookOutRow } from "@/lib/home/look-out-lists";
import { HeroLogo } from "./HeroLogo";

type Block = { name: ListName; says: string; short: string; count: number; examples: Example[] };
/** One block changes at a time, so each example stays for 6 seconds. */
const STEP = 2000;
const DAYS = 91;
const n = (value: number) => value.toLocaleString("en-US");
const month = (day: string) => `${dayText(day).split(" ")[1]} ${day.slice(0, 4)}`;

/** One square for each day, today last. A day with more posts shows the number. */
function Days({ days, today }: { days: NonNullable<Example["days"]>; today: string }) {
  const posts = new Map(days), end = Date.parse(today);
  return <div className="lo-days">{Array.from({ length: DAYS }, (_, index) => {
    const count = posts.get(new Date(end - (DAYS - 1 - index) * 86_400_000).toISOString().slice(0, 10));
    return <i key={index} className={count ? "is-on" : undefined}>{count && count > 1 ? count : null}</i>;
  })}</div>;
}
/** One square for each open job of the company; the dark ones are more than a year old. */
function Share({ part, whole }: { part: number; whole: number }) {
  const across = Math.max(8, Math.ceil(Math.sqrt(whole * 2.6)));
  return <div className="lo-share" style={{ gridTemplateColumns: `repeat(${across}, 1fr)`, maxWidth: across * 34 }}>{Array.from({ length: whole }, (_, index) => <i key={index} className={index < part ? "is-on" : undefined} />)}</div>;
}
const caption: Record<ListName, (item: Example) => string> = {
  again: (item) => item.note,
  places: (item) => item.note,
  year: (item) => `${n(item.part!)} of ${n(item.whole!)} jobs are over a year old`,
  older: () => "",
};

function Picture({ name, item, today }: { name: ListName; item: Example; today: string }) {
  if (name === "again") return <Days days={item.days!} today={today} />;
  if (name === "places") return <Share part={item.posts!} whole={item.posts!} />;
  if (name === "year") return <Share part={item.part!} whole={item.whole!} />;
  return <dl className="lo-dates"><div><dt>The job shows</dt><dd>{dayText(item.shown!, true)}</dd></div><div><dt>First posted</dt><dd>{month(item.first!)}</dd></div></dl>;
}

const ARROW = { back: "M15 5l-7 7 7 7", on: "M9 5l7 7-7 7" };
function Arrow({ way, label, onClick }: { way: keyof typeof ARROW; label: string; onClick: () => void }) {
  return <button type="button" onClick={onClick} aria-label={label}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ARROW[way]} /></svg></button>;
}

/** Four figures. Each one turns through its newest cases, and opens the list of all its jobs. */
export function LookOutBlocks({ blocks, today }: { blocks: Block[]; today: string }) {
  const [at, setAt] = useState(() => blocks.map(() => 0));
  const [open, setOpen] = useState<Block | null>(null);
  const [lists, setLists] = useState<Partial<Record<ListName, LookOutRow[] | "failed">>>({});
  const box = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const move = (block: number, step: number) => setAt((now) => now.map((value, index) => index === block ? (value + step + blocks[block].examples.length) % blocks[block].examples.length : value));

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let seen = false, turn = 0;
    const watch = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; }, { threshold: 0.2 });
    if (box.current) watch.observe(box.current);
    const timer = setInterval(() => {
      if (!seen || document.hidden || document.documentElement.hasAttribute("data-still") || document.querySelector("dialog[open]")) return;
      const block = turn++ % blocks.length;
      // A block waits while a person points at it or uses the keyboard in it.
      if (box.current?.children[block]?.matches(":hover, :has(:focus-visible)")) return;
      setAt((now) => now.map((value, index) => index === block ? (value + 1) % blocks[block].examples.length : value));
    }, STEP);
    return () => { clearInterval(timer); watch.disconnect(); };
  }, [blocks]);

  function show(block: Block) {
    setOpen(block);
    dialog.current?.showModal();
    if (Array.isArray(lists[block.name])) return;
    setLists((now) => ({ ...now, [block.name]: undefined }));
    fetch(`/home-lists/${block.name}`).then((response) => { if (!response.ok) throw new Error(`status ${response.status}`); return response.json() as Promise<LookOutRow[]>; })
      .then((rows) => setLists((now) => ({ ...now, [block.name]: rows })), () => setLists((now) => ({ ...now, [block.name]: "failed" })));
  }
  const rows = open ? lists[open.name] : undefined;

  return (
    <>
      <div className="lo-blocks" ref={box}>
        {blocks.map((block, index) => {
          const item = block.examples[at[index]], list = lists[block.name];
          // The list can be newer than the page. The block then takes its number.
          const count = Array.isArray(list) ? list.length : block.count;
          return (
            <div key={block.name} className={`lo-block lo-${block.name}`}>
              <button type="button" className="lo-all" onClick={() => show(block)} aria-haspopup="dialog">
                <b>{n(count)}</b><span className="t-wide">{block.says}</span><span className="t-phone">{block.short}</span><u>See all<span className="t-wide"> {n(count)}</span></u>
              </button>
              <div className="lo-pic" key={block.name === "again" ? "days" : item.id} aria-hidden="true"><Picture name={block.name} item={item} today={today} /></div>
              <div className="lo-item">
                <a key={item.id} href={`/job/${item.id}`}>
                  <HeroLogo key={item.domain} domain={item.domain} name={item.company} size={44} />
                  <span><b>{item.company}</b><span>{block.name === "year" ? caption.year(item) : item.title}</span>{block.name === "again" || block.name === "places" ? <span>{caption[block.name](item)}</span> : null}{block.name === "older" ? <span className="sr-only">{item.note}</span> : null}</span>
                </a>
                {block.examples.length > 1 ? <span className="lo-turn"><Arrow way="back" label="Previous example" onClick={() => move(index, -1)} /><Arrow way="on" label="Next example" onClick={() => move(index, 1)} /></span> : null}
              </div>
            </div>
          );
        })}
      </div>
      <dialog className="sg-list lo-list" ref={dialog} aria-labelledby="lo-list-title" onClose={() => setOpen(null)} onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
        {open ? <div>
          <header><h3 id="lo-list-title">{n(Array.isArray(rows) ? rows.length : open.count)} {open.says}</h3><button type="button" className="a-btn" onClick={() => dialog.current?.close()}>Close</button></header>
          <p className="lo-note">{open.name === "places" ? "Newest first. Each row is one role. Each place can be a real opening, or the company can hire one person for all the places. Ask how many people the company hires before you apply to more than one." : "Newest first. There can be a good reason: several openings, a job that is hard to fill, or software that posts it again. Ask if the job is still open before you apply."}</p>
          {rows === "failed" ? <p className="lo-note" role="alert">The list did not load. <button type="button" onClick={() => show(open)}>Try again</button></p>
            : !rows ? <p className="lo-note" role="status">Loading the jobs…</p>
            : <ul>{rows.map((row) => (
              <li key={row.id}>
                <HeroLogo domain={row.domain} name={row.company} size={34} />
                <p><a href={`/job/${row.id}`}><b>{row.company}</b> {row.title}</a><span>{row.place}</span></p>
                <span className="lo-fact">{row.note}</span>
              </li>
            ))}</ul>}
          <p className="sg-remove"><a href="/how-it-works#counts">How we count</a> <a href="/removal">Report a mistake</a></p>
        </div> : null}
      </dialog>
    </>
  );
}
