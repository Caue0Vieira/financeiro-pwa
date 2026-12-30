import type { AppNotice } from '../contracts';
import { addDays, dayInSaoPaulo } from '../date.ts';
import { silentTitle } from '../notices.ts';

/**
 * The database keeps one row per investment the bank stopped informing (that is what stops each one from
 * being told again), all with the same text. The list shows one notice per day for them. By day, so one
 * that goes silent later is a new notice, never hidden in another that was already read.
 */
export const joinedKind = 'investment_silent' satisfies AppNotice['kind'];

/** The rows behind a notice of the list. */
export const idsOf = ({ id, ids }: Pick<AppNotice, 'id' | 'ids'>) => ids ?? [id];

/** The instants between which the days of these rows fall, to read the whole of each day. */
export function daysOf(rows: AppNotice[]) {
  const days = rows.map(({ createdAt }) => dayInSaoPaulo(createdAt)).sort();
  const start = (day: string) => `${day}T00:00:00-03:00`;
  return { from: start(days[0]), before: start(addDays(days.at(-1)!, 1)) };
}

/**
 * A page of rows as the list shows it. `joined` has every row of that kind in the days of the page, also
 * the ones of other pages: the notice comes whole, where its newest row is, and only there.
 */
export function joinNotices(page: AppNotice[], joined: AppNotice[]): AppNotice[] {
  const days = new Map<string, AppNotice[]>();
  for (const row of joined) {
    const day = dayInSaoPaulo(row.createdAt);
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  return page.flatMap((row) => {
    if (row.kind !== joinedKind) return [row];
    const rows = days.get(dayInSaoPaulo(row.createdAt)) ?? [row];
    if (rows.some(({ id }) => Number(id) > Number(row.id))) return [];
    if (rows.length === 1) return [row];
    return [{ ...row, ids: rows.map(({ id }) => id), title: silentTitle(rows.length), read: rows.every(({ read }) => read) }];
  });
}

/** How many notices these unread rows of that kind are. */
export const countJoined = (createdAt: string[]) => new Set(createdAt.map(dayInSaoPaulo)).size;
