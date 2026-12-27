const DAY = 86_400_000;

/** Days when few people in the US and Canada post about jobs: 20 December to 3 January, and US Thanksgiving to the Sunday after it. */
export function isHolidaySeason(at: Date) {
  const month = at.getUTCMonth() + 1;
  const day = at.getUTCDate();
  if (month === 12) return day >= 20;
  if (month === 1) return day <= 3;
  if (month !== 11) return false;
  const firstWeekday = new Date(Date.UTC(at.getUTCFullYear(), 10, 1)).getUTCDay();
  const thanksgiving = 1 + ((4 - firstWeekday + 7) % 7) + 21;
  return day >= thanksgiving && day <= thanksgiving + 3;
}

/**
 * Days from `from` to `to`, without the days of a holiday season. So a network
 * that is quiet over the holidays is not called broken, and one that stays
 * quiet after them is.
 */
export function quietDays(from: Date, to: Date) {
  let quiet = 0;
  for (let at = from.getTime(); at < to.getTime();) {
    const next = Math.min((Math.floor(at / DAY) + 1) * DAY, to.getTime());
    if (!isHolidaySeason(new Date(at))) quiet += next - at;
    at = next;
  }
  return quiet / DAY;
}
