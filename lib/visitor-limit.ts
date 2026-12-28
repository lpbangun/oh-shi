const MANY_VISITORS = 5_000;

/**
 * Lets each visitor do one thing `max` times a day. It counts in the memory of
 * one Worker only, so no address is stored, and a new Worker starts at zero.
 * Anything that costs money or changes data needs a limit in the database too.
 */
export function visitorLimit(max: number) {
  const visits = { day: "", counts: new Map<string, number>() };
  return (address: string, now = new Date()) => {
    const day = now.toISOString().slice(0, 10);
    if (visits.day !== day || visits.counts.size > MANY_VISITORS) Object.assign(visits, { day, counts: new Map() });
    const count = (visits.counts.get(address) || 0) + 1;
    visits.counts.set(address, count);
    return count <= max;
  };
}
