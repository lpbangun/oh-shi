"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const SLOTS = 6;
const EVERY = 5000;

/** Six places around the search. Every 5 seconds one place, and only one, shows its next company. */
export function SwapTiles({ children }: { children: ReactNode[] }) {
  const slots = Array.from({ length: SLOTS }, (_, slot) => children.filter((_, index) => index % SLOTS === slot));
  const [turn, setTurn] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => {
      if (!document.hidden && !document.documentElement.hasAttribute("data-still") && !box.current?.matches(":hover, :focus-within")) setTurn((value) => value + 1);
    }, EVERY);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="hero-tiles" ref={box}>
      {slots.map((tiles, slot) => {
        // Places 0, 3, 1, 4, 2, 5 take turns, so two neighbours never change one after the other.
        const place = [0, 2, 4, 1, 3, 5][slot];
        const shown = Math.floor((turn + SLOTS - 1 - place) / SLOTS) % Math.max(1, tiles.length);
        return <div className="hero-slot" key={slot}>{tiles.map((tile, index) => <div key={index} className={index === shown ? "hero-face is-on" : "hero-face"} inert={index !== shown}>{tile}</div>)}</div>;
      })}
    </div>
  );
}
