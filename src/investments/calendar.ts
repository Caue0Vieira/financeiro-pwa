/**
 * Business days of the Brazilian fixed-income market (ANBIMA calendar, the 252 days a year that
 * CDI and the fixed-income curves use).
 *
 * Adapted from Carteirada (MIT): src/renda_fixa.py. See THIRD_PARTY_NOTICES.md.
 */

const dayMs = 86_400_000;

/** ISO date (YYYY-MM-DD) as a UTC day number, so differences are whole days. */
export const dayNumber = (iso: string) => Math.floor(Date.parse(iso.slice(0, 10) + "T00:00:00Z") / dayMs);
export const isoFromDay = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);

/** Easter Sunday (Meeus/Jones/Butcher), as a day number. */
function easter(year: number) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dayNumber(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
}

const fixed = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "12-25"];
const holidays = new Map<number, Set<number>>();

/**
 * National bank holidays: the fixed ones plus Carnival (Monday and Tuesday), Good Friday and
 * Corpus Christi; Consciência Negra (Nov 20) is national since 2024. Christmas Eve and the last
 * day of the year close the stock exchange, not the banks: CDI still accrues.
 */
function holidaysOf(year: number) {
  let set = holidays.get(year);
  if (!set) {
    const sunday = easter(year);
    set = new Set([
      ...fixed.map((day) => dayNumber(`${year}-${day}`)),
      ...(year >= 2024 ? [dayNumber(`${year}-11-20`)] : []),
      sunday - 48, sunday - 47, sunday - 2, sunday + 60,
    ]);
    holidays.set(year, set);
  }
  return set;
}

export function isBusinessDay(day: number) {
  const date = new Date(day * dayMs);
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidaysOf(date.getUTCFullYear()).has(day);
}

/** Business days after `from` up to `to`, inclusive of `to` (0 when `to` is not after `from`). */
export function businessDaysBetween(from: string, to: string) {
  let count = 0;
  for (let day = dayNumber(from) + 1; day <= dayNumber(to); day++) if (isBusinessDay(day)) count++;
  return count;
}

/**
 * Business days whose daily rate pays the money between `from` and `to`: a day's rate remunerates
 * that day up to the next one, so the day of the application counts and `to` itself does not.
 */
export function interestDays(from: string, to: string) {
  const days: string[] = [];
  for (let day = dayNumber(from); day < dayNumber(to); day++) if (isBusinessDay(day)) days.push(isoFromDay(day));
  return days;
}
