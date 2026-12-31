const DAY = 86_400_000;

/** The day of the month of the nth given weekday (0 = Sunday) of a month (1-12). n = -1 is the last one. */
function nthWeekday(year: number, month: number, weekday: number, n: number) {
  if (n > 0) return 1 + ((weekday - new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 7) % 7) + (n - 1) * 7;
  const last = new Date(Date.UTC(year, month, 0));
  return last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7);
}

/** US federal holidays as "month-day", with the weekday that is off when a fixed date falls on a weekend. */
function federalHolidays(year: number) {
  const days = [
    [1, nthWeekday(year, 1, 1, 3)], [2, nthWeekday(year, 2, 1, 3)], [5, nthWeekday(year, 5, 1, -1)],
    [9, nthWeekday(year, 9, 1, 1)], [10, nthWeekday(year, 10, 1, 2)], [11, nthWeekday(year, 11, 4, 4)],
  ];
  for (const [month, day] of [[1, 1], [6, 19], [7, 4], [11, 11], [12, 25]]) {
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    days.push([month, day]);
    if (weekday === 6 && day > 1) days.push([month, day - 1]);
    if (weekday === 0) days.push([month, day + 1]);
  }
  // 1 January on a Saturday gives 31 December of the year before off.
  if (new Date(Date.UTC(year + 1, 0, 1)).getUTCDay() === 6) days.push([12, 31]);
  return new Set(days.map(([month, day]) => `${month}-${day}`));
}

const EASTERN = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/**
 * The calendar of the scan for hiring posts: true on a Saturday, a Sunday and a US federal holiday, by the date in
 * US Eastern time. The scan of 00:10 UTC belongs to the evening before. Slow seasons are not rest days.
 */
export function scanRests(at: Date) {
  const day = new Date(`${EASTERN.format(at)}T00:00:00Z`);
  return day.getUTCDay() === 6 || day.getUTCDay() === 0 || federalHolidays(day.getUTCFullYear()).has(`${day.getUTCMonth() + 1}-${day.getUTCDate()}`);
}

/** Days since the scan before this one: 1 after a working day, 3 after a weekend, 4 after a weekend with a holiday next to it. */
export function daysSinceScan(now: Date) {
  let days = 1;
  while (scanRests(new Date(now.getTime() - days * DAY))) days += 1;
  return days;
}

/**
 * Days when few people in the US and Canada post about jobs: US federal
 * holidays, and two slow seasons that are our estimate, not a measurement
 * (20 December to 3 January, and the day before Thanksgiving to the Sunday after it).
 */
export function isSlowDay(at: Date) {
  const year = at.getUTCFullYear(), month = at.getUTCMonth() + 1, day = at.getUTCDate();
  if ((month === 12 && day >= 20) || (month === 1 && day <= 3)) return true;
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  if (month === 11 && day >= thanksgiving - 1 && day <= thanksgiving + 3) return true;
  return federalHolidays(year).has(`${month}-${day}`);
}

/**
 * Days from `from` to `to`, without slow days and weekends. So a network that is quiet over the holidays is not called
 * broken, and one that stays quiet after them is.
 */
export function quietDays(from: Date, to: Date) {
  let quiet = 0;
  for (let at = from.getTime(); at < to.getTime();) {
    const next = Math.min((Math.floor(at / DAY) + 1) * DAY, to.getTime());
    const day = new Date(at);
    if (day.getUTCDay() !== 6 && day.getUTCDay() !== 0 && !isSlowDay(day)) quiet += next - at;
    at = next;
  }
  return quiet / DAY;
}
