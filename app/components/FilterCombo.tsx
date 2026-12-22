"use client";

import { useId, useMemo, useRef, useState, type ReactNode } from "react";

export type ComboOption = { value: string; label: string; count?: number; icon?: ReactNode };

const MAX_SHOWN = 60;

/**
 * A filter field with a list of choices and their job counts. The reader types
 * to narrow the list. With allowText, text that is not in the list also counts.
 */
export function FilterCombo({ label, placeholder, value, options, allowText = false, onChange }: {
  label: string; placeholder: string; value: string; options: ComboOption[]; allowText?: boolean; onChange: (value: string) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const selected = options.find((option) => option.value.toLowerCase() === value.toLowerCase());
  const shown = useMemo(() => {
    const needle = (text || "").trim().toLowerCase();
    const starts = (option: ComboOption) => Number(!option.label.toLowerCase().startsWith(needle));
    const found = needle ? options.filter((option) => option.label.toLowerCase().includes(needle)).sort((a, b) => starts(a) - starts(b)) : options;
    return found.slice(0, MAX_SHOWN);
  }, [options, text]);

  const close = () => { setOpen(false); setText(null); setActive(-1); };
  const pick = (next: string) => { close(); if (next !== value) onChange(next); };
  const show = () => { if (!open) { setOpen(true); setActive(-1); } };
  const move = (step: number) => {
    show();
    const next = shown.length ? (active + step + shown.length) % shown.length : -1;
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  };
  const commit = () => {
    const typed = (text || "").trim();
    if (active >= 0 && shown[active]) return pick(shown[active].value);
    if (text === null) return close();
    if (!typed) return pick("");
    const exact = shown.find((option) => option.label.toLowerCase() === typed.toLowerCase());
    if (exact) return pick(exact.value);
    if (allowText) return pick(typed);
    if (shown[0]) return pick(shown[0].value);
  };

  return (
    <div className={value ? "fc is-set" : "fc"} ref={root}
      onBlur={(event) => { if (!root.current?.contains(event.relatedTarget)) close(); }}>
      <input ref={input} className="a-input fc-input" type="text" role="combobox" autoComplete="off" spellCheck={false}
        aria-label={label} aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
        placeholder={placeholder} value={text ?? selected?.label ?? value}
        onFocus={(event) => { show(); event.target.select(); }} onClick={show}
        onChange={(event) => { setText(event.target.value); setActive(-1); setOpen(true); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
          else if (event.key === "ArrowUp") { event.preventDefault(); move(active < 0 ? 0 : -1); }
          else if (event.key === "Enter") { event.preventDefault(); commit(); }
          else if (event.key === "Escape") close();
        }} />
      {value ? (
        <button type="button" className="fc-clear" aria-label={`Clear ${label.toLowerCase()}`} onClick={() => { pick(""); input.current?.focus(); close(); }}>×</button>
      ) : null}
      {/* Keep focus in the field, so a click on a choice does not close the list first. */}
      <ul id={`${id}-list`} role="listbox" aria-label={label} className="fc-list" hidden={!open} onMouseDown={(event) => event.preventDefault()}>
        {shown.map((option, index) => (
          <li key={option.value} id={`${id}-${index}`} role="option" aria-selected={option.value === selected?.value}
            className={index === active ? "fc-opt is-active" : "fc-opt"} onClick={() => pick(option.value)}>
            {open ? option.icon : null}
            <span className="fc-name">{option.label}</span>
            {option.count === undefined ? null : <span className="a-mono fc-count">{option.count.toLocaleString("en-US")}</span>}
          </li>
        ))}
        {shown.length === 0 ? (
          <li role="option" aria-selected={false} aria-disabled={!allowText} className="fc-opt" onClick={() => { if (allowText) commit(); }}>
            <span className="fc-name">{allowText ? `Search for “${(text || "").trim()}”` : "No match in the list"}</span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
