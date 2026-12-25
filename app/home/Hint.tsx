"use client";

import { useId } from "react";
import "./hint.css";

/** A small "i" that explains a title on hover, on focus and on touch. */
export function Hint({ label, children }: { label: string; children: string }) {
  const id = useId();
  return (
    <span className="hint">
      <button type="button" aria-label={label} aria-describedby={id}>i</button>
      <span role="tooltip" id={id}>{children}</span>
    </span>
  );
}
