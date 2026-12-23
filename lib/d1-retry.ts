/** D1 refuses work for a few seconds when it is overloaded; these errors pass. */
export function isTransientDatabaseError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /overloaded|Too many resources consumed|Network connection lost|storage caused object to be reset/i.test(message);
}

/** Runs a read again, after 1, 2 and 4 seconds, when D1 says it is overloaded. */
export async function retryWhenOverloaded<T>(read: () => Promise<T>, delaysMs = [1_000, 2_000, 4_000]): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      if (attempt >= delaysMs.length || !isTransientDatabaseError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
    }
  }
}
