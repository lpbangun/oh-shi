"use client";

import Link from "@/app/components/SiteLink";
import type { NextRound } from "@/lib/home/next-by-round";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { HeroLogo } from "./HeroLogo";

const EVERY = 8000;

const sentenceText = (company: NextRound["companies"][number]) =>
  company.sentence.reduce((sum, part) => sum + part.text.length, 0);
const sentenceKind = (company: NextRound["companies"][number]) => {
  const length = sentenceText(company);
  return length < 95 ? "short" : length < 125 ? "mid" : "long";
};

/**
 * One likely next company at a time, as one sentence. It moves through the newest
 * companies by round every 8 seconds, waits while a person points at it, uses the
 * keyboard in it, opens the "i" panel or hides the page, and stops for good after
 * a person picks a round.
 */
export function NextRoles({ rounds, order, days, children }: {
  rounds: NextRound[]; order: Array<[number, number]>; days: number; children?: ReactNode;
}) {
  const count = order.length;
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false);
  const [popOpen, setPopOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const timed = count > 1;
  const stopped = picked || !timed;

  useEffect(() => {
    if (stopped || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => {
      const area = box.current?.closest(".mo-next") ?? box.current;
      if (document.hidden || document.documentElement.hasAttribute("data-still") || popOpen || area?.matches(":hover, :focus-within")) return;
      setPopOpen(false);
      setAt((value) => (value + 1) % count);
    }, EVERY);
    return () => clearInterval(timer);
  }, [stopped, count, popOpen]);

  useEffect(() => {
    const update = () => setHidden(document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    if (!popOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setPopOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [popOpen]);

  const pickRound = (roundIndex: number) => {
    const next = order.findIndex(([round, company]) => round === roundIndex && company === 0);
    if (next < 0) return;
    setAt(next);
    setPicked(true);
    setPopOpen(false);
  };

  const shown = count ? order[Math.min(at, count - 1)] : null;
  const roundIndex = shown?.[0] ?? -1;
  const company = shown ? rounds[shown[0]].companies[shown[1]] : null;

  return (
    <div
      className={`nx${picked ? " is-picked" : ""}${popOpen ? " is-open" : ""}${hidden ? " is-hidden" : ""}`}
      ref={box}
      data-still={stopped ? "" : undefined}
    >
      <div className="nx-head">
        <h2>Just raised. Likely to hire next.</h2>
        <div className="nx-tabs" role="group" aria-label="Choose a round">
          {rounds.map((round, index) => {
            const selected = index === roundIndex;
            return (
              <button key={round.key} type="button" aria-label={round.label} aria-pressed={selected} disabled={round.companies.length === 0} onClick={() => pickRound(index)}>
                {round.short}
                <i key={selected ? `on-${at}` : "off"} />
              </button>
            );
          })}
        </div>
      </div>
      <div className="nx-stage">
        {order.map(([r, c], faceIndex) => {
          const item = rounds[r].companies[c];
          const on = faceIndex === Math.min(at, count - 1);
          return (
            <div key={`${rounds[r].key}-${item.id}`} className={`nx-face${on ? " is-on" : ""}`} inert={!on}>
              <p className="nx-say" data-len={sentenceKind(item)}>
                {item.sentence.map((part, index) => part.name ? (
                  <Link key={index} className="nx-co" href={item.href}>
                    <HeroLogo domain={item.domain || ""} name={part.text} size={44} />
                    {part.text}
                  </Link>
                ) : part.dim ? <span key={index} className="nx-dim">{part.text}</span> : <Fragment key={index}>{part.text}</Fragment>)}
              </p>
            </div>
          );
        })}
      </div>
      <div className="nx-foot">
        <span className="nx-guess">
          Our guess
          <button
            type="button"
            className="nx-i"
            aria-expanded={popOpen}
            aria-controls="nx-pop"
            aria-label="How we made this guess"
            onClick={() => setPopOpen((open) => !open)}
          >i</button>
        </span>
        {children}
      </div>
      {company ? (
        <div id="nx-pop" className="nx-pop" hidden={!popOpen}>
          {company.why != null ? <p>Why this guess: {company.why}.</p> : null}
          <p>
            {company.roles.map((role) => `${role.role} ${role.percent}${role.listedNow ? "" : " (no open job yet)"}`).join(", ")}.
          </p>
          <p>{`These are types of role for the next ${days} days, from the company's own job board. They are not open jobs.`}</p>
        </div>
      ) : null}
    </div>
  );
}
