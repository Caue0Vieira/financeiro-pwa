import type { Card, Entry } from "../../contracts.ts";
import { shiftMonth } from "../../date.ts";
import { projectedInstallments } from "../../installments.ts";

/**
 * "Parcelas que acabam": how much a month gets free and from when, only with purchases already made.
 * No forecast of the balance.
 */

export type OpenPurchase = {
  key: string;
  name: string;
  cardId?: string;
  /** The installment of the month the screen starts at, or the next one. */
  number: number;
  count: number;
  /** What the line costs in the month the screen starts at (those add up to `base`). */
  amount: number;
  /** Nothing to pay in that month: the month of the next installment, and `amount` is that one's. */
  later?: string;
  lastMonth: string;
};

export type Payoff = {
  /** What the installments cost in the month the screen starts at. */
  base: number;
  /** First month with none of them; null when there are none. */
  freeFrom: string | null;
  /** The six months ahead. */
  months: { month: string; amount: number }[];
  purchases: OpenPurchase[];
  /** Some installments were counted by their number ("3 de 10"), the bank not having sent them yet. */
  estimated: boolean;
  /** Cards whose installments may not all be here: the real monthly value can be higher. */
  missing: string[];
};

/** How far ahead installments are followed (months). */
const horizon = 48;
const monthOf = (entry: Entry) => entry.invoiceMonth ?? entry.date.slice(0, 7);
const monthNumber = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const nameOf = (description: string) => description.replace(/\b(parc(ela)?\.?\s*)?\d{1,2}\s*(\/|de)\s*\d{1,2}\b/gi, "").replace(/[\s\-*]+$/, "").replace(/\s+/g, " ").trim();

export function installmentPayoff(entries: Entry[], cards: Card[], today: string): Payoff {
  const current = today.slice(0, 7);
  const rows = entries.filter((entry) => !entry.projected && entry.installmentNumber && (entry.installmentCount ?? 0) > 1
    && entry.kind === "expense" && entry.amount < 0);
  const fromBank = rows.filter((entry) => entry.source === "pluggy" && entry.cardId);
  const ahead = Array.from({ length: horizon }, (_, index) => shiftMonth(current, index));
  const projected = ahead.flatMap((month) => projectedInstallments(fromBank, month, today));
  const all = [...rows.filter((entry) => monthOf(entry) >= current), ...projected];

  const byMonth = new Map<string, number>();
  for (const entry of all) byMonth.set(monthOf(entry), (byMonth.get(monthOf(entry)) ?? 0) - entry.amount);
  const next = shiftMonth(current, 1);
  // The month running is already on its way; the screen starts at the next one while it has any.
  const start = byMonth.get(next) ? next : current;

  // One line per purchase: same card, name, count and first month.
  const groups = new Map<string, Entry[]>();
  for (const entry of all) {
    const same = `${entry.cardId ?? entry.accountId ?? ""}|${nameOf(entry.description).toLowerCase()}|${entry.installmentCount}|${monthNumber(monthOf(entry)) - entry.installmentNumber!}`;
    // A number already in the line belongs to another, equal purchase.
    let key = same;
    for (let other = 2; groups.get(key)?.some((row) => row.installmentNumber === entry.installmentNumber); other++) key = `${same}|${other}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  // A purchase that ends before the month the screen starts at is not part of its numbers.
  const purchases = [...groups].flatMap(([key, list]) => {
    list.sort((a, b) => monthOf(a).localeCompare(monthOf(b)) || a.installmentNumber! - b.installmentNumber!);
    const shown = list.find((entry) => monthOf(entry) >= start);
    if (!shown) return [];
    const month = monthOf(shown);
    return [{
      key,
      name: nameOf(shown.description),
      ...(shown.cardId && { cardId: shown.cardId }),
      number: shown.installmentNumber!,
      count: shown.installmentCount!,
      amount: -list.filter((entry) => monthOf(entry) === month).reduce((sum, entry) => sum + entry.amount, 0),
      ...(month > start && { later: month }),
      lastMonth: monthOf(list[list.length - 1]),
    }];
  }).sort((a, b) => a.lastMonth.localeCompare(b.lastMonth) || a.name.localeCompare(b.name, "pt-BR"));

  const paying = [...byMonth].filter(([, amount]) => amount > 0).map(([month]) => month).sort();
  // A purchase the bank stopped sending before its last installment is not carried on: it may be missing here.
  const stopped = new Set<string>();
  for (const entry of fromBank) {
    const left = entry.installmentCount! - entry.installmentNumber!;
    const last = shiftMonth(monthOf(entry), left);
    if (left > 0 && last >= current && !all.some((other) => other.cardId === entry.cardId
      && other.installmentCount === entry.installmentCount && nameOf(other.description) === nameOf(entry.description))) stopped.add(entry.cardId!);
  }
  const withInstallments = new Set(rows.map((entry) => entry.cardId));
  const missing = cards.filter((card) => stopped.has(card.id) || (card.historyIncomplete && withInstallments.has(card.id))).map((card) => card.name);

  return {
    base: byMonth.get(start) ?? 0,
    freeFrom: paying.length ? shiftMonth(paying[paying.length - 1], 1) : null,
    months: Array.from({ length: 6 }, (_, index) => {
      const month = shiftMonth(start, index);
      return { month, amount: byMonth.get(month) ?? 0 };
    }),
    purchases,
    estimated: projected.length > 0,
    missing,
  };
}
