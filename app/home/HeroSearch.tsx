"use client";

import { useEffect, useRef, useState } from "react";
import { parseNaturalLanguageJobSearch } from "@/lib/natural-language-job-search";
import "./search.css";

const EXAMPLES = ["Sales jobs in New York over $120K, posted this week", "Chief of staff at an early startup in San Francisco", "Remote design jobs"];

/** What the search understands of the sentence, in short parts; empty while it reads plain words only. */
function understood(text: string) {
  if (text.trim().length < 3) return [];
  const { interpretation, filters } = parseNaturalLanguageJobSearch(text);
  const known = Object.entries(filters).some(([name, value]) => name !== "q" && value);
  if (!known) return [];
  return interpretation.replace(/^Searching /, "").split(" · ").map((part) =>
    part.replace(/since (\d{4}-\d{2}-\d{2})/, (_, day: string) => `since ${new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}`));
}

/** The field in the hero. A click moves it to the middle of the window, larger, and the page behind it blurs. */
export function HeroSearch() {
  const [text, setText] = useState("");
  const small = useRef<HTMLFormElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);

  function open() {
    const box = dialog.current;
    if (!box || box.open) return;
    const from = small.current?.getBoundingClientRect();
    box.showModal();
    field.current?.focus();
    const to = box.querySelector(".qs-field")?.getBoundingClientRect();
    if (from && to && from.bottom > 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const x = from.left + from.width / 2 - (to.left + to.width / 2), y = from.top + from.height / 2 - (to.top + to.height / 2);
      box.animate([{ transform: `translate(${x}px, ${y}px) scale(${from.width / to.width})`, opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = (event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");
      if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); open(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const parts = understood(text);
  return (
    <>
      <form className="hero-search" action="/postings" method="get" role="search" ref={small}>
        <input className="hero-input" type="search" name="q" placeholder="Describe the job you want" aria-label="Describe the job you want" autoComplete="off"
          value={text} onChange={(event) => { setText(event.target.value); open(); }} onClick={open} />
        <button type="submit" className="a-btn hero-go">Search</button>
      </form>
      <dialog className="qs" ref={dialog} aria-labelledby="qs-title" onClick={(event) => { if (event.target === dialog.current) dialog.current?.close(); }}>
        <form className="qs-box" action="/postings" method="get" role="search">
          <div className="qs-head">
            <h2 id="qs-title">Describe the job you want</h2>
            <button type="button" className="qs-close" onClick={() => dialog.current?.close()}>Close</button>
          </div>
          <div className="qs-field">
            <input ref={field} type="text" inputMode="search" name="q" placeholder="For example: sales jobs in New York over $120K" aria-labelledby="qs-title" autoComplete="off" enterKeyHint="search" value={text} onChange={(event) => setText(event.target.value)} />
            <button type="submit">Search</button>
          </div>
          <div className="qs-under" aria-live="polite">
            {parts.length ? <p className="qs-read"><span>We look for</span>{parts.map((part) => <b key={part}>{part}</b>)}</p> : <p>Write it as you would say it. For example:</p>}
          </div>
          <ul className="qs-examples">
            {EXAMPLES.map((example) => <li key={example}><a href={`/postings?q=${encodeURIComponent(example)}`}>{example}</a></li>)}
          </ul>
        </form>
      </dialog>
    </>
  );
}
