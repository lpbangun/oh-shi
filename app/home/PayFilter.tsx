"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { PAY_CHOICES, type PostingsFilters } from "@/lib/home/postings-shared";

type PayPatch = Partial<Pick<PostingsFilters, "minPay" | "maxPay" | "pay">>;
type Draft = { from: string; to: string };

function payLabel(minPay: string, maxPay: string, pay: boolean) {
  if (minPay && maxPay) return `$${minPay}K–$${maxPay}K`;
  if (minPay) return `$${minPay}K or more`;
  if (maxPay) return `Up to $${maxPay}K`;
  if (pay) return "States pay";
  return "Any pay";
}

/** The pay field: quick choices, a typed yearly range and "states pay". */
export function PayFilter({ minPay, maxPay, pay, onChange }: {
  minPay: string; maxPay: string; pay: boolean; onChange: (patch: PayPatch) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const fromInput = useRef<HTMLInputElement | null>(null);
  const toInput = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const applied = useRef({ minPay, maxPay });
  const change = useRef(onChange);

  useEffect(() => { change.current = onChange; }, [onChange]);
  useEffect(() => { applied.current = { minPay, maxPay }; }, [minPay, maxPay]);

  const setDraftValues = (next: Draft | null) => {
    draftRef.current = next;
    setDraft(next);
  };

  const commit = useCallback(() => {
    const typed = draftRef.current;
    if (!typed) return;
    const now = applied.current;
    const clean = (raw: string, fallback: string) => {
      const text = raw.trim();
      if (!text) return "";
      if (!/^\d+$/.test(text)) return fallback;
      // Many people type 150000 for $150K.
      const number = Number(text) >= 1000 ? Math.round(Number(text) / 1000) : Number(text);
      return number >= 10 && number <= 999 ? String(number) : fallback;
    };
    let min = clean(typed.from, now.minPay);
    let max = clean(typed.to, now.maxPay);
    if (min && max && Number(min) > Number(max)) [min, max] = [max, min];
    draftRef.current = null;
    setDraft(null);
    if (min !== now.minPay || max !== now.maxPay) {
      applied.current = { minPay: min, maxPay: max };
      change.current({ minPay: min, maxPay: max });
    }
  }, []);

  const closeWithCommit = useCallback(() => {
    commit();
    setOpen(false);
  }, [commit]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) closeWithCommit();
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, closeWithCommit]);

  const label = payLabel(minPay, maxPay, pay);
  const panelId = `${id}-panel`;
  const shownFrom = draft ? draft.from : minPay;
  const shownTo = draft ? draft.to : maxPay;
  const updateDraft = (patch: Partial<Draft>) => {
    setDraftValues({ ...(draftRef.current ?? { from: minPay, to: maxPay }), ...patch });
  };
  const choose = (value: string) => {
    const next = value === "" ? { minPay: "", maxPay: "", pay: false } : { minPay: value, maxPay: "" };
    setDraftValues(null);
    applied.current = { minPay: next.minPay, maxPay: next.maxPay };
    change.current(next);
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div className="pf" ref={root}
      onBlur={(event) => {
        // Safari names no next element for a click on the checkbox; a click outside is handled above.
        if (open && event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) closeWithCommit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        commit();
        setOpen(false);
        trigger.current?.focus();
      }}>
      <button ref={trigger} type="button" className={minPay || maxPay || pay ? "a-input po-select po-pay-btn is-set" : "a-input po-select po-pay-btn"}
        aria-label={`Pay: ${label}`} aria-expanded={open} aria-controls={panelId} aria-haspopup="dialog"
        onMouseDown={(event) => { if (open) event.preventDefault(); }}
        onClick={() => {
          if (open) { closeWithCommit(); trigger.current?.focus(); return; }
          setDraftValues(null);
          setOpen(true);
        }}>
        <span className="po-pay-value">{label}</span>
      </button>
      <div id={panelId} className="pf-panel" role="dialog" aria-label="Pay" hidden={!open}
        onMouseDown={(event) => {
          const target = event.target as HTMLElement;
          if (!target.closest("input, button, label")) event.preventDefault();
        }}>
        <div className="pf-quick">
          {PAY_CHOICES.map(([value, text]) => (
            <button key={value || "any"} type="button" className="a-chip" aria-pressed={value ? minPay === value && !maxPay : !minPay && !maxPay && !pay}
              onMouseDown={(event) => event.preventDefault()} onClick={() => choose(value)}>{text}</button>
          ))}
        </div>
        <div className="pf-range">
          <div className="pf-field">
            <label htmlFor={`${id}-from`}>From</label>
            <input ref={fromInput} id={`${id}-from`} className="a-input" type="number" inputMode="numeric" min={0}
              aria-describedby={`${id}-unit`} value={shownFrom}
              onChange={(event) => updateDraft({ from: event.target.value })}
              onBlur={(event) => { if (event.relatedTarget === toInput.current || event.relatedTarget === fromInput.current) return; commit(); }}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />
          </div>
          <div className="pf-field">
            <label htmlFor={`${id}-to`}>To</label>
            <input ref={toInput} id={`${id}-to`} className="a-input" type="number" inputMode="numeric" min={0}
              aria-describedby={`${id}-unit`} value={shownTo}
              onChange={(event) => updateDraft({ to: event.target.value })}
              onBlur={(event) => { if (event.relatedTarget === fromInput.current || event.relatedTarget === toInput.current) return; commit(); }}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />
          </div>
        </div>
        <p className="pf-note" id={`${id}-unit`}>In thousands of dollars a year: 120 is $120K.</p>
        <label className="pf-check">
          <input type="checkbox" checked={pay} onChange={(event) => change.current({ pay: event.target.checked })} />
          Only jobs that state pay
        </label>
      </div>
    </div>
  );
}
