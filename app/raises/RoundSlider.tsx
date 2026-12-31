"use client";

import { useId, useRef, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { LAST_STOP, ROUND_STOPS, roundRange, roundRangeParams, roundRangeWords } from "@/lib/raise-rounds";
import { useSlide } from "../home/useSlide";
import "../home/postings.css";

/** Width of a thumb as the finger feels it. See .po-pay-input. */
const THUMB = 36;
const SHORT_NAMES = ["Pre", "Seed", "A", "B", "C", "D+"];

type RoundState = { lo: number; hi: number };

const clampStop = (value: number) => Math.max(0, Math.min(LAST_STOP, Math.round(value)));

function stateFromProps(from: number, to: number): RoundState {
  const a = clampStop(from);
  const b = clampStop(to);
  return { lo: Math.min(a, b), hi: Math.max(a, b) };
}

const sameRange = (a: ReturnType<typeof roundRange>, b: ReturnType<typeof roundRange>) =>
  a === b || (a !== null && b !== null && a.from === b.from && a.to === b.to);

function moveLower(state: RoundState, value: number): RoundState {
  const lo = Math.min(state.hi, clampStop(value));
  if (lo === state.lo) return state;
  return { ...state, lo };
}

function moveUpper(state: RoundState, value: number): RoundState {
  const hi = Math.max(state.lo, clampStop(value));
  if (hi === state.hi) return state;
  return { ...state, hi };
}

function urlFor(query: string, state: RoundState) {
  const rangeQuery = new URLSearchParams(roundRangeParams(roundRange(state.lo, state.hi))).toString();
  const all = [query, rangeQuery].filter(Boolean).join("&");
  return all ? `/raises?${all}` : "/raises";
}

export function RoundSlider({ from, to, query }: { from: number; to: number; query: string }) {
  const router = useRouter();
  const id = useId();
  const labelId = `${id}-label`;
  const loRef = useRef<HTMLInputElement>(null);
  const hiRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  /** A drag that starts on a thumb and ends beside it also gives a click; that click must move nothing. */
  const pressedTrack = useRef(false);
  const start = stateFromProps(from, to);
  const propKey = `${start.lo}\u0000${start.hi}`;

  const putBack = (state: RoundState) => {
    if (loRef.current && Number(loRef.current.value) !== state.lo) loRef.current.value = String(state.lo);
    if (hiRef.current && Number(hiRef.current.value) !== state.hi) hiRef.current.value = String(state.hi);
  };

  const slide = useSlide<RoundState>({
    propKey,
    fromProp: () => stateFromProps(from, to),
    stateKey: (state) => `${state.lo}\u0000${state.hi}`,
    send: (state) => {
      if (sameRange(roundRange(state.lo, state.hi), roundRange(start.lo, start.hi))) return;
      router.push(urlFor(query, state), { scroll: false });
    },
    mounted: (state) => {
      const loShown = Number(loRef.current?.value);
      const hiShown = Number(hiRef.current?.value);
      let next = state;
      if (Number.isFinite(loShown) && loShown !== state.lo) next = moveLower(next, loShown);
      if (Number.isFinite(hiShown) && hiShown !== state.hi) next = moveUpper(next, hiShown);
      if (next !== state) return next;
      putBack(state);
      return null;
    },
  });
  const state = slide.state;
  const words = roundRangeWords(roundRange(state.lo, state.hi));
  const lowText = ROUND_STOPS[state.lo].label;
  const highText = ROUND_STOPS[state.hi].label;
  const lowZ = state.lo === state.hi && state.lo > LAST_STOP / 2 ? 2 : 1;
  const highZ = state.lo === state.hi && state.lo <= LAST_STOP / 2 ? 2 : 1;
  const loPct = `${(state.lo / LAST_STOP) * 100}%`;
  const hiPct = `${(state.hi / LAST_STOP) * 100}%`;

  const moveLo = (value: number) => {
    const current = slide.stateRef.current;
    const next = moveLower(current, value);
    if (next !== current) slide.move(next);
    else putBack(current);
  };
  const moveHi = (value: number) => {
    const current = slide.stateRef.current;
    const next = moveUpper(current, value);
    if (next !== current) slide.move(next);
    else putBack(current);
  };

  const onTrackClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!pressedTrack.current) return;
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= THUMB) return;
    const value = clampStop(((event.clientX - rect.left - THUMB / 2) / (rect.width - THUMB)) * LAST_STOP);
    const current = slide.stateRef.current;
    const dLo = Math.abs(value - current.lo);
    const dHi = Math.abs(value - current.hi);
    const upper = current.lo === current.hi ? current.lo <= LAST_STOP / 2 : dHi <= dLo;
    const next = upper ? moveUpper(current, value) : moveLower(current, value);
    if (next === current) return;
    slide.start();
    slide.move(next);
    (upper ? hiRef.current : loRef.current)?.focus();
  };

  return (
    <div className="po-slider po-pay-slider rb-round-slider" role="group" aria-labelledby={labelId}>
      <div className="po-slider-head">
        <span id={labelId} className="po-slider-label">Round</span>
        <span className="po-slider-value">{words}</span>
      </div>
      <div ref={trackRef} className="po-pay-track" onClick={onTrackClick}
        onPointerDown={(event) => { pressedTrack.current = !(event.target as HTMLElement).closest("input"); }}
        style={{ "--po-pay-lo": loPct, "--po-pay-hi": hiPct } as CSSProperties}>
        <div className="po-pay-rail" aria-hidden="true" />
        <input ref={loRef} className="po-range po-pay-input" type="range" min={0} max={LAST_STOP} step={1} value={state.lo}
          aria-label="Earliest round" aria-valuetext={lowText}
          style={{ zIndex: lowZ }}
          onChange={(event) => moveLo(Number(event.target.value))}
          {...slide.handlers} />
        <input ref={hiRef} className="po-range po-pay-input" type="range" min={0} max={LAST_STOP} step={1} value={state.hi}
          aria-label="Latest round" aria-valuetext={highText}
          style={{ zIndex: highZ }}
          onChange={(event) => moveHi(Number(event.target.value))}
          {...slide.handlers} />
      </div>
      <div className="rb-round-stops" aria-hidden="true">
        {SHORT_NAMES.slice(0, ROUND_STOPS.length).map((name, index) => (
          <span key={name} className={index >= state.lo && index <= state.hi ? "rb-round-stop rb-round-in" : "rb-round-stop"}>{name}{index === 0 ? <span className="rb-round-long">-seed</span> : null}</span>
        ))}
      </div>
    </div>
  );
}
