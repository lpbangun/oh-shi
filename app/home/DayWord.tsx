"use client";

import { dayWord } from "@/lib/home/when";
import { useNow } from "./useNow";

/** "today", "yesterday" or "12 Dec", right also when the page comes from the store. */
export function DayWord({ at, served, on }: { at: string; served: number; /** Writes "on 12 Dec". */ on?: boolean }) {
  const word = dayWord(at, useNow(served));
  return <>{on && /\d/.test(word) ? `on ${word}` : word}</>;
}
