/**
 * The month's budget without typing: the month's own value; else the last one the user set; else a
 * reference from the usual spending. The reference is the median of the last complete months (up to
 * 6, at least 3), rounded to R$ 10: one month out of the ordinary doesn't move it. Zero saved is a
 * value too (no limit). A month already gone never takes a value set for another one (editing an old
 * month doesn't change those that went by), nor a calculated one in place of what it showed.
 */
import type { BudgetSource, Entry } from './contracts.ts';
import { median } from './detected.ts';
import { shiftMonth } from './date.ts';

export const referenceMonths = { most: 6, least: 3 };

export function typicalSpending(history: Pick<Entry, 'date' | 'amount' | 'kind'>[], month: string, today: string) {
  const current = today.slice(0, 7);
  const until = month.slice(0, 7) < current ? month.slice(0, 7) : current;
  if (!history.length) return null;
  const firstDate = history.reduce((first, entry) => entry.date < first ? entry.date : first, history[0].date);
  // The month the history starts in only counts when it starts with the month.
  const complete = Number(firstDate.slice(8, 10)) <= 3 ? firstDate.slice(0, 7) : shiftMonth(firstDate.slice(0, 7), 1);
  const totals = new Map<string, number>();
  for (const entry of history) {
    const period = entry.date.slice(0, 7);
    if (period < complete || period >= until || (entry.kind !== 'expense' && entry.kind !== 'refund')) continue;
    totals.set(period, (totals.get(period) ?? 0) - entry.amount);
  }
  // A month with no spending at all is a hole in the data, not a cheap month.
  const months = [...totals].filter(([, total]) => total > 0).sort(([a], [b]) => a.localeCompare(b)).slice(-referenceMonths.most);
  if (months.length < referenceMonths.least) return null;
  const amount = Math.round(median(months.map(([, total]) => total)) / 1000) * 1000;
  return amount > 0 ? { amount, months: months.length } : null;
}

export function monthBudget({ month, own, lastSet, history, today }: {
  month: string;
  /** Saved for this month; absent when nothing was. */
  own?: number;
  /** The newest value saved for an earlier month (zero included). */
  lastSet?: { month: string; amount: number } | null;
  history: Pick<Entry, 'date' | 'amount' | 'kind'>[];
  today: string;
}): { budget: number; budgetSource?: BudgetSource } {
  const period = month.slice(0, 7);
  if (own !== undefined) return own > 0 ? { budget: own } : { budget: 0, budgetSource: { kind: 'removed', month: period } };
  if (lastSet && period < today.slice(0, 7)) return { budget: 0, budgetSource: { kind: 'unrecorded' } };
  if (lastSet) {
    const since = lastSet.month.slice(0, 7);
    return lastSet.amount > 0
      ? { budget: lastSet.amount, budgetSource: { kind: 'carried', month: since } }
      : { budget: 0, budgetSource: { kind: 'removed', month: since } };
  }
  const usual = typicalSpending(history, month, today);
  return usual ? { budget: usual.amount, budgetSource: { kind: 'estimate', months: usual.months } } : { budget: 0 };
}
