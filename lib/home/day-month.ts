export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const dayMonth = (value: string) => {
  const d = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isNaN(d.valueOf()) ? "" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

/** The same, with the year when asked. */
export const dayText = (value: string, withYear = false) => `${dayMonth(value)}${withYear ? ` ${value.slice(0, 4)}` : ""}`;
