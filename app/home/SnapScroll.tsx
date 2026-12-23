"use client";

import { useEffect, useState } from "react";
import { SCREENS } from "./useFit";
import "./snap.css";

const LOCK = 760;
const screens = () => [...document.querySelectorAll<HTMLElement>("[data-screen]")];

/** True when a list or a menu under the pointer can still scroll that way itself. */
function scrollsInside(target: EventTarget | null, down: boolean) {
  for (let node = target instanceof Element ? target : null; node && node !== document.body; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
      if (down ? node.scrollTop + node.clientHeight < node.scrollHeight - 2 : node.scrollTop > 2) return true;
    }
  }
  return false;
}

/**
 * One turn of the wheel moves one section, then the page holds for a moment.
 * The styles alone also snap, for touch, keys and the scroll bar; but there a short
 * turn of a mouse wheel falls back to the same section, which feels stuck.
 */
export function SnapScroll() {
  const [names, setNames] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  useEffect(() => {
    const media = window.matchMedia(SCREENS);
    let held = 0, last = 0, size = 0;
    const place = () => screens().findLastIndex((item) => item.getBoundingClientRect().top <= window.innerHeight * 0.4);
    const wheel = (event: WheelEvent) => {
      if (!media.matches || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || !event.deltaY) return;
      const down = event.deltaY > 0;
      if (document.querySelector("dialog[open]") || scrollsInside(event.target, down)) return;
      const all = screens(), height = window.innerHeight;
      const tops = all.map((item) => Math.round(item.getBoundingClientRect().top));
      const now = tops.findLastIndex((top) => top <= 4);
      if (now < 0) return;
      const bottom = Math.round(all[now].getBoundingClientRect().bottom);
      // A section that is taller than the window scrolls as usual until its end.
      if (all[now].offsetHeight > height + 4 && (down ? bottom > height + 4 : tops[now] < -4)) return;
      if (!down && tops[now] >= -4 && now === 0) return;
      event.preventDefault();
      const time = performance.now(), amount = Math.abs(event.deltaY);
      // A touchpad sends events long after the finger stops: only a pause or a stronger push counts as a new move.
      const fresh = time - last > 160 || amount > size * 1.5 + 12;
      last = time; size = amount;
      if (time < held || !fresh) return;
      held = time + LOCK;
      const to = down ? tops[now + 1] ?? document.documentElement.scrollHeight : tops[now] < -4 ? tops[now] : tops[now - 1];
      window.scrollTo({ top: window.scrollY + to, behavior: "smooth" });
    };
    const mark = () => setAt(Math.max(0, place()));
    const first = requestAnimationFrame(() => { setNames(screens().map((item) => item.dataset.screen || "")); mark(); });
    window.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("scroll", mark, { passive: true });
    return () => { cancelAnimationFrame(first); window.removeEventListener("wheel", wheel); window.removeEventListener("scroll", mark); };
  }, []);
  return (
    <nav className="rail" aria-label="Sections of this page">
      {names.map((name, index) => (
        <button key={name} type="button" aria-current={index === at ? "true" : undefined} onClick={() => screens()[index]?.scrollIntoView({ behavior: "smooth", block: "start" })}><span>{name}</span></button>
      ))}
    </nav>
  );
}
