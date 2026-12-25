"use client";

import { useRef, useState } from "react";
import "./copy-button.css";

/** Copies `text`. When the browser refuses, it selects the text in `targetId` so the reader can copy it. */
export function CopyButton({ text, label, done = "Copied", targetId, primary }: { text: string; label: string; done?: string; targetId: string; primary?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "selected">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  async function copy() {
    let next: "copied" | "selected" = "copied";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      next = "selected";
      const node = document.getElementById(targetId);
      if (node) window.getSelection()?.selectAllChildren(node);
    }
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2500);
  }
  return (
    <>
      <button type="button" className={primary ? "a-btn cn-copy" : "a-btn a-btn-ghost cn-copy"} onClick={copy}>
        {state === "copied" ? done : label}
      </button>
      <span className="cn-sr" role="status">{state === "copied" ? "Copied" : state === "selected" ? "The text is selected. Copy it now." : ""}</span>
    </>
  );
}
