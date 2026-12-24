/** Text as numbers: every text has DIMENSIONS numbers, and close meanings point the same way. */
export const DIMENSIONS = 384;

/** One signed byte per number: 512 characters a text, with almost no loss in the ranking. */
export function packVector(vector: readonly number[]) {
  const length = Math.hypot(...vector) || 1;
  let bytes = "";
  for (const value of vector) bytes += String.fromCharCode(Math.round((value / length) * 127) & 255);
  return btoa(bytes);
}

/** Row n of the result belongs to packed[n]. */
export function unpackVectors(packed: readonly string[]) {
  const values = new Int8Array(packed.length * DIMENSIONS);
  packed.forEach((row, index) => {
    const bytes = atob(row);
    for (let at = 0; at < DIMENSIONS; at += 1) values[index * DIMENSIONS + at] = bytes.charCodeAt(at);
  });
  return values;
}

/** How close each row is to the wish, 1 at most when the wish has length 1. */
export function similarities(wish: Float32Array, values: Int8Array) {
  const scores = new Float32Array(values.length / DIMENSIONS);
  for (let row = 0; row < scores.length; row += 1) {
    const start = row * DIMENSIONS;
    let sum = 0;
    let square = 0;
    for (let index = 0; index < DIMENSIONS; index += 1) {
      const value = values[start + index];
      sum += wish[index] * value;
      square += value * value;
    }
    scores[row] = square ? sum / Math.sqrt(square) : 0;
  }
  return scores;
}

export function closest(wish: Float32Array, values: Int8Array, count: number) {
  return Array.from(similarities(wish, values), (score, index) => ({ score, index })).sort((a, b) => b.score - a.score).slice(0, count);
}
