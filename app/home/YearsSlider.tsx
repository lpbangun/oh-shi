"use client";

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { MOST_YEARS, yearsThatFit } from "@/lib/my-years";

const MAX_STOP = MOST_YEARS + 1;
const WAIT = 300;

function positionFromYears(myYears: string) {
  if (myYears === "") return 0;
  const years = Number(myYears);
  return Number.isInteger(years) && years >= 0 && years <= MOST_YEARS ? years + 1 : 0;
}

function yearsFromPosition(position: number) {
  if (position === 0) return "";
  return String(Math.min(MOST_YEARS, position - 1));
}

function yearsWords(position: number) {
  if (position === 0) return "Any";
  const years = position - 1;
  if (years === 0) return "None";
  if (years >= MOST_YEARS) return `${MOST_YEARS}+ years`;
  return years === 1 ? "1 year" : `${years} years`;
}

function yearsHint(myYears: string) {
  if (!myYears) return "";
  const years = Number(myYears);
  const { from, to } = yearsThatFit(years);
  if (to === null) return `Jobs that ask for ${from} years or more.`;
  const line = `Jobs that ask for ${from} to ${to} ${to === 1 ? "year" : "years"}.`;
  return years === 0 ? `${line} Jobs where 0 years is enough come first.` : line;
}

export function YearsSlider({ myYears, onChange, onSlideStart, onSlideEnd }: {
  myYears: string;
  onChange: (myYears: string) => void;
  onSlideStart?: () => void;
  onSlideEnd?: () => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const [position, setPosition] = useState(() => positionFromYears(myYears));
  const positionRef = useRef(position);
  const lastProp = useRef(myYears);
  const lastSent = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerDown = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const onChangeRef = useRef(onChange);
  const onSlideStartRef = useRef(onSlideStart);
  const onSlideEndRef = useRef(onSlideEnd);

  useEffect(() => {
    onChangeRef.current = onChange;
    onSlideStartRef.current = onSlideStart;
    onSlideEndRef.current = onSlideEnd;
  });

  useEffect(() => {
    if (lastProp.current === myYears) return;
    lastProp.current = myYears;
    if (timer.current !== undefined && myYears === lastSent.current) return;
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    lastSent.current = myYears;
    const next = positionFromYears(myYears);
    positionRef.current = next;
    setPosition(next);
  }, [myYears]);

  useEffect(() => () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
  }, []);

  const schedule = (next: number) => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    const value = yearsFromPosition(next);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      lastSent.current = value;
      onChangeRef.current(value);
      if (!pointerDown.current) onSlideEndRef.current?.();
    }, WAIT);
  };

  const move = (next: number) => {
    const clamped = Math.min(MAX_STOP, Math.max(0, next));
    positionRef.current = clamped;
    setPosition(clamped);
    schedule(clamped);
  };

  // The slider moves before the code of the page is ready; that first move counts too.
  useEffect(() => {
    const shown = Number(inputRef.current?.value);
    if (Number.isInteger(shown) && shown !== positionRef.current) move(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const endPointer = () => {
    if (!pointerDown.current) return;
    pointerDown.current = false;
    if (timer.current === undefined) onSlideEndRef.current?.();
  };

  const value = yearsFromPosition(position);
  const words = yearsWords(position);
  const hint = yearsHint(value);
  const fill = `${(position / MAX_STOP) * 100}%`;

  return (
    <div className="po-years">
      <div className="po-years-head">
        <label className="po-years-label" htmlFor={id}>Your experience</label>
        <span className="po-years-value">{words}</span>
      </div>
      <input ref={inputRef} id={id} className="po-years-input" type="range" min={0} max={MAX_STOP} step={1} value={position}
        aria-valuetext={words} aria-describedby={hint ? hintId : undefined}
        style={{ "--po-years-fill": fill } as CSSProperties}
        onChange={(event) => move(Number(event.target.value))}
        onPointerDown={() => {
          pointerDown.current = true;
          onSlideStartRef.current?.();
        }}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onKeyDown={(event) => {
          if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
            pointerDown.current = false;
            onSlideStartRef.current?.();
          }
        }} />
      <p id={hintId} className="po-years-hint">{hint}</p>
    </div>
  );
}
