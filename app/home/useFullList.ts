"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * The full list behind the first rows of a section. It loads when the section is less than
 * one screen away, or at the first use of a control. A failed load is tried again at the next use.
 */
export function useFullList<T>(name: "jobs" | "companies", near: RefObject<HTMLElement | null>) {
  const [list, setList] = useState<T[] | null>(null);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const load = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setFailed(false);
    fetch(`/home-lists/${name}`).then((response) => { if (!response.ok) throw new Error(`status ${response.status}`); return response.json() as Promise<T[]>; })
      .then(setList, () => { running.current = false; setFailed(true); });
  }, [name]);
  useEffect(() => {
    const box = near.current;
    if (!box) return;
    const watch = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { watch.disconnect(); load(); } }, { rootMargin: "100% 0px" });
    watch.observe(box);
    return () => watch.disconnect();
  }, [near, load]);
  return { list, failed, load };
}
