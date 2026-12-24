"use client";

import { useEffect, useState, type RefObject } from "react";

/** The windows where one section fills one screen. snap.css uses the same rule. */
export const SCREENS = "(prefers-reduced-motion: no-preference) and (min-width: 1161px) and (min-height: 600px), (prefers-reduced-motion: no-preference) and (min-width: 1000px) and (min-height: 720px)";

/** How many rows (or items, when the list has columns) fit in the list while one section fills one screen. In all other windows the list has its usual length. */
export function useFit(ref: RefObject<HTMLElement | null>, rowHeight: number, usual: number, columns = 1) {
  const [rows, setRows] = useState(usual);
  useEffect(() => {
    const box = ref.current, screens = window.matchMedia(SCREENS);
    if (!box) return;
    const measure = () => {
      const across = columns > 1 ? getComputedStyle(box).gridTemplateColumns.split(" ").length : 1;
      setRows(screens.matches ? Math.max(3, Math.floor((box.clientHeight + 2) / rowHeight)) * across : usual);
    };
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    screens.addEventListener("change", measure);
    return () => { watch.disconnect(); screens.removeEventListener("change", measure); };
  }, [ref, rowHeight, usual, columns]);
  return rows;
}
