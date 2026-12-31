"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

const WAIT = 300;
const MOVE_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];

type SlideOptions<S> = {
  /** Changes when the values in the address that this slider shows change. */
  propKey: string;
  /** Builds the slider state from the current address values. */
  fromProp: () => S;
  /** The value that is sent to the page. */
  stateKey: (state: S) => string;
  /** Sends a settled move to the page. */
  send: (state: S) => void;
  /** A move that happened before hydration; null when nothing moved. */
  mounted?: (state: S) => S | null;
  onSlideStart?: () => void;
  onSlideEnd?: () => void;
};

/** The timer, last sent value, mount move and pointer state that both sliders share. */
export function useSlide<S>(options: SlideOptions<S>) {
  const [state, setState] = useState<S>(() => options.fromProp());
  const stateRef = useRef(state);
  const lastProp = useRef(options.propKey);
  const lastSent = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerDown = useRef(false);
  const latest = useRef(options);

  useEffect(() => {
    latest.current = options;
  });

  const schedule = (next: S) => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    const key = latest.current.stateKey(next);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      lastSent.current = key;
      latest.current.send(next);
      if (!pointerDown.current) latest.current.onSlideEnd?.();
    }, WAIT);
  };

  useEffect(() => {
    if (lastProp.current === options.propKey) return;
    lastProp.current = options.propKey;
    if (timer.current !== undefined && options.propKey === lastSent.current) return;
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    lastSent.current = options.propKey;
    const next = latest.current.fromProp();
    stateRef.current = next;
    setState(next);
  }, [options.propKey]);

  const move = (next: S) => {
    stateRef.current = next;
    setState(next);
    schedule(next);
  };

  // The slider moves before the code of the page is ready; that first move counts too.
  useEffect(() => {
    const next = latest.current.mounted?.(stateRef.current);
    if (next !== null && next !== undefined) move(next);
    return () => {
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = () => latest.current.onSlideStart?.();
  const pointerEnd = () => {
    if (!pointerDown.current) return;
    pointerDown.current = false;
    if (timer.current === undefined) latest.current.onSlideEnd?.();
  };
  /** For the range inputs of the slider. */
  const handlers = {
    onPointerDown: () => { pointerDown.current = true; start(); },
    onPointerUp: pointerEnd,
    onPointerCancel: pointerEnd,
    onKeyDown: (event: KeyboardEvent) => {
      if (!MOVE_KEYS.includes(event.key)) return;
      pointerDown.current = false;
      start();
    },
  };

  return { state, stateRef, move, start, handlers };
}
