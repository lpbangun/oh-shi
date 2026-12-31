/**
 * A company's mark: the letters and the pattern behind them, for a company
 * without a picture or a logo. Pure and deterministic, so the server and the
 * browser draw the same mark.
 */

const LEGAL_ENDINGS = new Set(["inc", "llc", "corp", "ltd", "co"]);

/** One or two capital letters, or up to three leading digits. */
export function markLetters(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);
  const kept = [...words];
  while (kept.length > 1 && LEGAL_ENDINGS.has(kept[kept.length - 1].toLowerCase())) kept.pop();
  if (!kept.length) return "?";
  const first = kept[0];
  if (/^\p{N}/u.test(first)) return [.../^\p{N}+/u.exec(first)![0]].slice(0, 3).join("");
  const initial = (word: string) => (/[\p{L}\p{N}]/u.exec(word)?.[0] ?? "").toUpperCase();
  const letters = kept.slice(0, 2).map(initial).join("");
  return letters || "?";
}

/** FNV-1a with a final mix: a small, stable 32-bit hash of the name. */
function hash(name: string): number {
  let value = 2166136261;
  for (let index = 0; index < name.length; index += 1) {
    value ^= name.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b);
  value ^= value >>> 16;
  return value >>> 0;
}

/** A small deterministic generator (mulberry32) seeded from the name's hash. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A grid of 8 columns and 5 rows, each cell 0 (empty), 1 (light) or 2 (strong).
 * About one third of the cells are filled. Rows are returned top to bottom.
 */
export function markPattern(name: string): number[][] {
  const seed = hash(name);
  const next = generator(seed);
  const cells = Array.from({ length: 40 }, () => 0);
  const places = Array.from({ length: 40 }, (_, index) => index);
  for (let index = places.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1));
    [places[index], places[other]] = [places[other], places[index]];
  }
  const filled = 13 + (seed % 2);
  for (let index = 0; index < filled; index += 1) {
    cells[places[index]] = next() < 0.5 ? 1 : 2;
  }
  return Array.from({ length: 5 }, (_, row) => cells.slice(row * 8, row * 8 + 8));
}

export const MARK_TONES = ["pink", "peach", "blue", "green"] as const;
export type MarkTone = (typeof MARK_TONES)[number];

/** One of four quiet tones, from the same hash as the pattern. */
export function markTone(name: string): MarkTone {
  return MARK_TONES[hash(name) % MARK_TONES.length];
}
