"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const EVERY = 5000;

/**
 * One place for four figures. It shows the next one every 5 seconds, and it waits
 * while a person points at it, uses the keyboard in it or stops the page.
 * After a person picks a figure it does not move again.
 */
export function RollingStats({ stats }: { stats: { key: string; tab: string; panel: ReactNode }[] }) {
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (picked || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => {
      if (!document.hidden && !document.documentElement.hasAttribute("data-still") && !box.current?.matches(":hover, :focus-within")) setAt((value) => (value + 1) % stats.length);
    }, EVERY);
    return () => clearInterval(timer);
  }, [picked, stats.length]);
  return (
    <div className={picked ? "ro is-picked" : "ro"} ref={box}>
      <div className="ro-tabs" role="group" aria-label="Choose a figure">
        {stats.map((stat, index) => <button key={stat.key} type="button" aria-pressed={index === at} onClick={() => { setAt(index); setPicked(true); }}>{stat.tab}<i key={index === at ? `on-${at}` : "off"} /></button>)}
      </div>
      <div className="ro-stage">
        {stats.map((stat, index) => <div key={stat.key} className={`ro-face ro-${stat.key}${index === at ? " is-on" : ""}`} inert={index !== at}>{stat.panel}</div>)}
      </div>
    </div>
  );
}
