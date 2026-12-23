/**
 * Keeps the last result in memory. A result younger than ttlMs is used again,
 * and an older one is used when the database does not answer. It stores values
 * only, because a Worker cannot share a pending promise between requests.
 */
export function lastGood<T>(load: () => Promise<T>, ttlMs: number, now = () => Date.now()) {
  let kept: { value: T; at: number } | null = null;
  return async (): Promise<T> => {
    if (kept && now() - kept.at < ttlMs) return kept.value;
    try {
      const value = await load();
      kept = { value, at: now() };
      return value;
    } catch (error) {
      if (!kept) throw error;
      console.error("Database read failed; the last good copy is shown.", error);
      return kept.value;
    }
  };
}
