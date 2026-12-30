/**
 * Words that depend on the time now. A stored page can be more than an hour old, so the
 * browser counts them (app/home/useNow.ts); the server gives only the date itself.
 */
import { dayMonth } from "./day-month";

const DAY = 86_400_000;
const NEW_YORK = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", dateStyle: "short" });
/** The day in New York, as one text to compare. */
export const dayKey = (time: number) => NEW_YORK.format(time);

/** "4 h ago" inside a day, "2 d ago" after it. */
export function ago(value: string, now: number) {
  const hours = Math.max(0, Math.floor((now - Date.parse(value)) / 3_600_000));
  return hours < 1 ? "just now" : hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** "Today", "Yesterday", or nothing for another day. */
export function nearDay(key: string, now: number) {
  return key === dayKey(now) ? "Today" : key === dayKey(now - DAY) ? "Yesterday" : "";
}

/** "today", "yesterday" or "12 Dec", for the day in New York. */
export function dayWord(value: string, now: number) {
  const time = Date.parse(value);
  // A copy from before this rule holds the word itself.
  if (Number.isNaN(time) || !/^\d{4}-/.test(value)) return value;
  return nearDay(dayKey(time), now).toLowerCase() || dayMonth(value);
}
