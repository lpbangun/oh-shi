"use client";

import { useEffect } from "react";

const EVERY = 6000;

/**
 * On a phone the figures are one row of cards that a person moves sideways. This moves the row
 * to the next card every 6 seconds while the section is in view. A touch stops it for good.
 */
export function MosaicRoll() {
  useEffect(() => {
    const row = document.getElementById("market");
    if (!row || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const phone = window.matchMedia("(max-width: 720px)");
    let seen = false, stopped = false;
    const watch = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; }, { threshold: 0.6 });
    watch.observe(row);
    const stop = () => { stopped = true; };
    row.addEventListener("pointerdown", stop, { passive: true });
    const timer = setInterval(() => {
      if (stopped || !seen || !phone.matches || document.hidden || document.documentElement.hasAttribute("data-still")) return;
      const cards = [...row.children].filter((card): card is HTMLElement => card instanceof HTMLElement && card.offsetWidth > 0);
      const next = cards.find((card) => card.offsetLeft > row.scrollLeft + 8);
      const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 8;
      row.scrollTo({ left: end || !next ? 0 : next.offsetLeft, behavior: "smooth" });
    }, EVERY);
    return () => { clearInterval(timer); watch.disconnect(); row.removeEventListener("pointerdown", stop); };
  }, []);
  return null;
}
