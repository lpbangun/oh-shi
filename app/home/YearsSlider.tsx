"use client";

import { useId, useRef, type CSSProperties } from "react";
import { MOST_YEARS, yearsThatFit } from "@/lib/my-years";
import { sentence } from "@/lib/home/postings-shared";
import { useSlide } from "./useSlide";

const MAX_STOP = MOST_YEARS + 1;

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

export function YearsSlider({ myYears, fromWords, onChange, onSlideStart, onSlideEnd }: {
  myYears: string;
  /** What the search words say about experience; it counts until the slider is moved. */
  fromWords?: string;
  onChange: (myYears: string) => void;
  onSlideStart?: () => void;
  onSlideEnd?: () => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const inputRef = useRef<HTMLInputElement>(null);
  const slide = useSlide({
    propKey: myYears,
    fromProp: () => positionFromYears(myYears),
    stateKey: (position) => yearsFromPosition(position),
    send: (position) => onChange(yearsFromPosition(position)),
    mounted: (position) => {
      const shown = Number(inputRef.current?.value);
      return Number.isInteger(shown) && shown >= 0 && shown <= MAX_STOP && shown !== position ? shown : null;
    },
    onSlideStart,
    onSlideEnd,
  });
  const position = slide.state;
  const move = (next: number) => slide.move(Math.min(MAX_STOP, Math.max(0, next)));

  const value = yearsFromPosition(position);
  const words = !value && fromWords ? "From your search" : yearsWords(position);
  const hint = value ? yearsHint(value) : fromWords ? sentence(fromWords) : "";
  const fill = `${(position / MAX_STOP) * 100}%`;

  return (
    <div className="po-slider po-years">
      <div className="po-slider-head">
        <label className="po-slider-label" htmlFor={id}>Your experience</label>
        <span className="po-slider-value po-years-value">{words}</span>
      </div>
      <input ref={inputRef} id={id} className="po-range po-years-input" type="range" min={0} max={MAX_STOP} step={1} value={position}
        aria-valuetext={words} aria-describedby={hint ? hintId : undefined}
        style={{ "--po-range-fill": fill } as CSSProperties}
        onChange={(event) => move(Number(event.target.value))}
        {...slide.handlers} />
      <p id={hintId} className="po-slider-hint po-years-hint">{hint}</p>
    </div>
  );
}
