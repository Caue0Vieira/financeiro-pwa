/**
 * Revisão da semana: what went out from Monday to Sunday against the usual of the eight weeks
 * before. It counts what "Ritmo do mês" counts (see spent.ts). Feed it `FinanceService.entries`
 * from `weekHistoryFrom(end)` to `end`.
 */
import { addDays } from "../../date.ts";
import { spentUntil, type SpentEntry } from "./spent.ts";

const weeksBack = 8;
/** With less history than this there is no "normal" to compare with. */
const weeksNeeded = 4;

const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** The week under review: the last Monday-to-Sunday that is over; on a Sunday, the one ending that day. */
export function reviewWeek(today: string) {
  const end = addDays(today, -weekdayOf(today));
  return { start: addDays(end, -6), end };
}

/** The Home card shows up from Sunday to Tuesday. */
export const reviewDay = (today: string) => weekdayOf(today) <= 2;

export const weekHistoryFrom = (end: string) => addDays(end, -6 - weeksBack * 7);

export function weekReview<E extends SpentEntry>(entries: E[], end: string) {
  const start = addDays(end, -6);
  const rows = spentUntil(entries, end);
  const between = (from: string, to: string) =>
    rows.reduce((sum, row) => (row.date >= from && row.date <= to ? sum - row.amount : sum), 0);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, i);
    return { date, amount: between(date, date) };
  });
  const total = between(start, end);
  const firstDate = entries.reduce((first, entry) => (entry.date < first ? entry.date : first), end);
  // Newest first. A week only counts when the history reaches its first days.
  const earlier = Array.from({ length: weeksBack }, (_, i) => {
    const from = addDays(start, -7 * (i + 1));
    const to = addDays(from, 6);
    return { start: from, end: to, total: between(from, to) };
  }).filter((week) => firstDate <= addDays(week.start, 2));
  const normal = earlier.length >= weeksNeeded
    ? Math.round(earlier.reduce((sum, week) => sum + week.total, 0) / earlier.length)
    : null;
  const week = rows.filter((row) => row.date >= start);
  return {
    start,
    end,
    total,
    days,
    normal,
    difference: normal === null ? null : total - normal,
    biggest: week.filter((row) => row.amount < 0).sort((a, b) => a.amount - b.amount).slice(0, 3),
    spentAnything: week.length > 0,
    earlier,
  };
}

const part = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("pt-BR", { ...options, timeZone: "UTC" });

/** "21 a 27 de dezembro", or "28 de dezembro a 3 de janeiro" across two months. */
export function weekLabel(start: string, end: string) {
  const long = (date: string) => part(date, { day: "numeric", month: "long" });
  return start.slice(0, 7) === end.slice(0, 7) ? `${Number(start.slice(8))} a ${long(end)}` : `${long(start)} a ${long(end)}`;
}

/** "quinta, 24" */
export const dayName = (date: string) => `${part(date, { weekday: "long" }).replace("-feira", "")}, ${Number(date.slice(8))}`;
/** "qui" */
export const shortDayName = (date: string) => part(date, { weekday: "short" }).replace(".", "");

const seenKey = "cintila-revisao-vista";
/** Opened or dismissed: the Home card of that week stays away (kept on this device). */
export const reviewSeen = (end: string, store: Pick<Storage, "getItem"> | undefined = globalThis.localStorage) =>
  store?.getItem(seenKey) === end;
export function markReviewSeen(end: string, store: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  try {
    store?.setItem(seenKey, end);
  } catch {
    // Without storage the card just shows again.
  }
}
