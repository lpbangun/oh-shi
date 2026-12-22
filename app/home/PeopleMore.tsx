"use client";

import { useState, type ReactNode } from "react";

/** Keeps the long tail of the list closed until the reader asks for it. */
export function PeopleMore({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (open) return <>{children}</>;
  return (
    <li className="pp-more">
      <button type="button" className="a-btn a-btn-ghost" onClick={() => setOpen(true)}>Show {count} more</button>
    </li>
  );
}
