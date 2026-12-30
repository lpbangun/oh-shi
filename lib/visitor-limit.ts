const MANY_VISITORS = 5_000;

/** One home or office with IPv6 has many addresses, and they start with the same four groups. */
export function visitorKey(address: string) {
  if (!address.includes(":")) return address;
  const [start, end] = address.toLowerCase().split("::");
  const groups = start ? start.split(":") : [];
  const last = end ? end.split(":") : [];
  while (end !== undefined && groups.length + last.length < 8) groups.push("0");
  return [...groups, ...last].slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

/**
 * Adds up something for each visitor and day, and gives the new sum. It counts
 * in the memory of one Worker only, so no address is stored, and a new Worker
 * starts at zero. Anything that costs money or changes data needs a limit in the
 * database too.
 */
export function visitorCount() {
  const visits = { day: "", counts: new Map<string, number>() };
  return (key: string, add = 0, now = new Date()) => {
    const day = now.toISOString().slice(0, 10);
    if (visits.day !== day || visits.counts.size > MANY_VISITORS) Object.assign(visits, { day, counts: new Map() });
    const count = (visits.counts.get(key) || 0) + add;
    if (add) visits.counts.set(key, count);
    return count;
  };
}

/** Lets each visitor do one thing `max` times a day. */
export function visitorLimit(max: number) {
  const count = visitorCount();
  return (address: string, now = new Date()) => count(visitorKey(address), 1, now) <= max;
}
