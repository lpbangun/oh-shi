"use client";

import { useId, useRef, type CSSProperties } from "react";
import { payWords, sentence } from "@/lib/home/postings-shared";
import { useSlide } from "./useSlide";

const MAX = 300;
const MIN_UPPER = 10;
/** Width of a thumb as the finger feels it; the circle in it is smaller. See .po-pay-input. */
const THUMB = 36;

type PayState = { lo: number; hi: number; min: string; max: string };
type PayPatch = { minPay: string; maxPay: string; pay: false };

const snap = (value: number) => Math.max(0, Math.min(MAX, Math.round(value / 10) * 10));

function lowerFromValue(minPay: string) {
  if (!minPay) return 0;
  const value = Number(minPay);
  return Number.isFinite(value) ? snap(value) : 0;
}

function upperFromValue(maxPay: string) {
  if (!maxPay) return MAX;
  const value = Number(maxPay);
  return Number.isFinite(value) ? Math.max(MIN_UPPER, snap(value)) : MAX;
}

function stateFromProps(minPay: string, maxPay: string): PayState {
  return { lo: lowerFromValue(minPay), hi: upperFromValue(maxPay), min: minPay, max: maxPay };
}

function moveLower(state: PayState, value: number): PayState {
  const max = Number(state.max);
  const ceiling = state.max && Number.isFinite(max) ? Math.min(MAX, Math.floor(max / 10) * 10) : MAX;
  const lo = Math.min(ceiling, snap(value));
  if (lo === state.lo) return state;
  return { ...state, lo, min: lo === 0 ? "" : String(lo) };
}

function moveUpper(state: PayState, value: number): PayState {
  const min = Number(state.min);
  const floor = state.min && Number.isFinite(min) ? Math.max(MIN_UPPER, Math.ceil(min / 10) * 10) : MIN_UPPER;
  const hi = Math.min(MAX, Math.max(MIN_UPPER, floor, snap(value)));
  if (hi === state.hi) return state;
  return { ...state, hi, max: hi === MAX ? "" : String(hi) };
}

export function PaySlider({ minPay, maxPay, pay, fromWords, onChange, onSlideStart, onSlideEnd }: {
  minPay: string;
  maxPay: string;
  pay: boolean;
  /** What the search words say about pay; it counts until a handle is moved. */
  fromWords?: string;
  onChange: (patch: PayPatch) => void;
  onSlideStart?: () => void;
  onSlideEnd?: () => void;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const loRef = useRef<HTMLInputElement>(null);
  const hiRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  /** A drag that starts on a thumb and ends beside it also gives a click; that click must move nothing. */
  const pressedTrack = useRef(false);
  const propKey = `${minPay}\u0000${maxPay}`;
  const slide = useSlide({
    propKey,
    fromProp: () => stateFromProps(minPay, maxPay),
    stateKey: (state) => `${state.min}\u0000${state.max}`,
    send: (state) => onChange({ minPay: state.min, maxPay: state.max, pay: false }),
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
    onSlideStart,
    onSlideEnd,
  });
  const state = slide.state;
  const typed = !state.min && !state.max && !pay ? fromWords : undefined;
  const words = typed ? "From your search" : payWords(state.min, state.max, pay);
  const hint = state.min || state.max ? "Jobs that state pay in this range." : pay ? "Jobs that state pay." : typed ? sentence(typed) : "";
  const lowText = state.min ? `$${state.min}K` : "No lowest pay";
  const highText = state.max ? `$${state.max}K` : "No highest pay";
  const lowZ = state.lo === state.hi && state.lo > MAX / 2 ? 2 : 1;
  const highZ = state.lo === state.hi && state.lo <= MAX / 2 ? 2 : 1;
  const loPct = `${(state.lo / MAX) * 100}%`;
  const hiPct = `${(state.hi / MAX) * 100}%`;

  const putBack = (state: PayState) => {
    if (loRef.current && Number(loRef.current.value) !== state.lo) loRef.current.value = String(state.lo);
    if (hiRef.current && Number(hiRef.current.value) !== state.hi) hiRef.current.value = String(state.hi);
  };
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
    const value = snap(((event.clientX - rect.left - THUMB / 2) / (rect.width - THUMB)) * MAX);
    const current = slide.stateRef.current;
    const dLo = Math.abs(value - current.lo);
    const dHi = Math.abs(value - current.hi);
    const upper = current.lo === current.hi ? current.lo <= MAX / 2 : dHi <= dLo;
    const next = upper ? moveUpper(current, value) : moveLower(current, value);
    if (next === current) return;
    slide.start();
    slide.move(next);
    (upper ? hiRef.current : loRef.current)?.focus();
  };

  return (
    <div className="po-slider po-pay-slider" role="group" aria-labelledby={labelId}>
      <div className="po-slider-head">
        <span id={labelId} className="po-slider-label">Pay a year</span>
        <span className="po-slider-value">{words}</span>
      </div>
      <div ref={trackRef} className="po-pay-track" onClick={onTrackClick}
        onPointerDown={(event) => { pressedTrack.current = !(event.target as HTMLElement).closest("input"); }}
        style={{ "--po-pay-lo": loPct, "--po-pay-hi": hiPct } as CSSProperties}>
        <div className="po-pay-rail" aria-hidden="true" />
        <input ref={loRef} className="po-range po-pay-input" type="range" min={0} max={MAX} step={10} value={state.lo}
          aria-label="Lowest pay" aria-valuetext={lowText} aria-describedby={hint ? hintId : undefined}
          style={{ zIndex: lowZ }}
          onChange={(event) => moveLo(Number(event.target.value))}
          {...slide.handlers} />
        <input ref={hiRef} className="po-range po-pay-input" type="range" min={0} max={MAX} step={10} value={state.hi}
          aria-label="Highest pay" aria-valuetext={highText} aria-describedby={hint ? hintId : undefined}
          style={{ zIndex: highZ }}
          onChange={(event) => moveHi(Number(event.target.value))}
          {...slide.handlers} />
      </div>
      <p id={hintId} className="po-slider-hint">{hint}</p>
    </div>
  );
}
