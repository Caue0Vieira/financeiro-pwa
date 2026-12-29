/**
 * Ritmo do mês: what was spent so far this month against the same day of the last three months.
 * Calculation only; the screen waits for Design. Feed it `FinanceService.entries` from
 * `paceFrom(today)` to `today`.
 */
import { dateInMonth, shiftMonth } from "../../date.ts";
import { spentUntil, type SpentEntry } from "./spent.ts";

const monthsBack = 3;
/** A month only counts when the history reaches its first days; a month begun halfway would look cheap. */
const startedBy = 5;

export const paceFrom = (today: string) => `${shiftMonth(today.slice(0, 7), -monthsBack)}-01`;

const lengthOf = (month: string) => Number(dateInMonth(month, 31).slice(8));

export type Pace = {
  month: string;
  day: number;
  /** One point per day of the month, running totals in cents: `spent` stops at today. */
  points: { day: number; spent: number | null; usual: number | null }[];
  spent: number;
  /** Average of the earlier months on this same day; null when there is no month to compare with. */
  usual: number | null;
  /** spent - usual: positive means spending faster than usual. */
  difference: number | null;
  /** Which earlier months went into `usual`, oldest first. */
  compared: string[];
};

export function monthPace(entries: SpentEntry[], today: string): Pace {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8));
  const length = lengthOf(month);
  const rows = spentUntil(entries, today);
  const firstDate = entries.reduce((first, entry) => (entry.date < first ? entry.date : first), today);

  /** Running total by day of one month: index 0 is day 1. */
  const running = (of: string) => {
    const days = new Array<number>(lengthOf(of)).fill(0);
    for (const row of rows) if (row.date.startsWith(of)) days[Number(row.date.slice(8)) - 1] -= row.amount;
    for (let i = 1; i < days.length; i++) days[i] += days[i - 1];
    return days;
  };

  const compared = Array.from({ length: monthsBack }, (_, i) => shiftMonth(month, i - monthsBack))
    .filter((of) => firstDate <= dateInMonth(of, startedBy) && rows.some((row) => row.date.startsWith(of)));
  const earlier = compared.map(running);
  // Day 31 of a shorter month is its last day, and the last day of this month is the whole month.
  const usualAt = (at: number) => earlier.length
    ? Math.round(earlier.reduce((sum, days) => sum + days[at >= length ? days.length - 1 : Math.min(at, days.length) - 1], 0) / earlier.length)
    : null;

  const current = running(month);
  const spent = current[day - 1];
  const usual = usualAt(day);
  return {
    month,
    day,
    points: Array.from({ length }, (_, i) => ({ day: i + 1, spent: i < day ? current[i] : null, usual: usualAt(i + 1) })),
    spent,
    usual,
    difference: usual === null ? null : spent - usual,
    compared,
  };
}
