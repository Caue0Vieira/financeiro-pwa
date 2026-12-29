/**
 * Installments still to come when the bank only sends the current one ("3 de 10"): worked out for
 * the screens of what is ahead. Never stored and never part of a total; the real one, once it
 * arrives, takes its place.
 */
import type { Entry } from "./contracts.ts";
import { dateInMonth, shiftMonth } from "./date.ts";

/**
 * Cents an installment of one purchase may differ from another: rounding, or a little more that the
 * bank charged (when in doubt it is the same purchase, so nothing shows twice).
 */
const near = (amount: number) => Math.max(5, Math.abs(amount) / 10);
const monthNumber = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthOf = (entry: Entry) => entry.invoiceMonth ?? entry.date.slice(0, 7);
/** The purchase's text without the "3/10" the bank may put in it. */
const purchaseName = (description: string) => description.toLocaleLowerCase("pt-BR")
  .replace(/\b(parc(ela)?\.?\s*)?\d{1,2}\s*(\/|de)\s*\d{1,2}\b/g, "").replace(/\s+/g, " ").trim();

/** `entries` are the rows grouped here; `numbers` also holds the ones paid ahead. */
type Purchase = { start: number; amount: number; numbers: Set<number>; latest: Entry; entries: Entry[] };

/**
 * A group charged in one month only, ahead of the schedule of an equal purchase that already existed
 * then, is that purchase paid early (perhaps with a discount): its numbers are paid, and the group is
 * not a purchase of its own.
 */
function paidAhead(purchases: Purchase[]) {
  const left = [...purchases];
  // The last numbers first: a group paid ahead never owns another one.
  for (const group of [...purchases].sort((a, b) => a.start - b.start)) {
    const month = monthOf(group.latest);
    if (group.entries.some((entry) => monthOf(entry) !== month)) continue;
    const owner = left.find((other) => other !== group && other.entries.some((entry) => monthOf(entry) <= month)
      && group.entries.every((entry) => other.start + entry.installmentNumber! - 1 > monthNumber(month)
        && Math.abs(entry.amount) <= Math.abs(other.amount) + near(other.amount)));
    if (!owner) continue;
    for (const number of group.numbers) owner.numbers.add(number);
    left.splice(left.indexOf(group), 1);
  }
  return left;
}

/** "LOJA 2/10" projected as the 3rd says 3/10. */
const renumbered = (description: string, from: number, count: number, to: number) =>
  description.replace(new RegExp(`\\b(0?)${from}(\\s*(?:/|de)\\s*0?${count})\\b`, "i"),
    (_, zero: string, rest: string) => `${zero && to < 10 ? zero : ""}${to}${rest}`);

/**
 * The installments of `month` (current or later) that no entry holds yet. `known` are the bank's
 * card installments of the last months and ahead. A purchase the bank stopped sending (nothing
 * since before last month) is not carried on.
 */
export function projectedInstallments(known: readonly Entry[], month: string, today: string): Entry[] {
  const current = today.slice(0, 7);
  if (month < current) return [];
  // One purchase: same card, text and count, about the same amount, and the same first month.
  const purchases = new Map<string, Purchase[]>();
  const rows = known.filter((entry) => entry.cardId && entry.installmentNumber && (entry.installmentCount ?? 0) > 1)
    .sort((a, b) => monthOf(a).localeCompare(monthOf(b)) || a.installmentNumber! - b.installmentNumber! || a.id.localeCompare(b.id));
  for (const entry of rows) {
    const number = entry.installmentNumber!;
    const start = monthNumber(monthOf(entry)) - (number - 1);
    const key = `${entry.cardId}\u0000${purchaseName(entry.description)}\u0000${entry.installmentCount}`;
    const same = purchases.get(key) ?? [];
    purchases.set(key, same);
    // A closing day that shifts can move one installment by a month. The closest one, when two fit.
    const [purchase] = same.filter((item) => !item.numbers.has(number) && Math.abs(item.start - start) <= 1
      && Math.abs(item.amount - entry.amount) <= near(item.amount))
      .sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start) || Math.abs(a.amount - entry.amount) - Math.abs(b.amount - entry.amount));
    if (purchase) {
      purchase.numbers.add(number);
      purchase.entries.push(entry);
      if (number >= purchase.latest.installmentNumber!) Object.assign(purchase, { latest: entry, start, amount: entry.amount });
    } else same.push({ start, amount: entry.amount, numbers: new Set([number]), latest: entry, entries: [entry] });
  }
  return [...purchases.values()].flatMap(paidAhead).flatMap(({ latest, numbers }) => {
    const last = monthOf(latest);
    const ahead = monthNumber(month) - monthNumber(last);
    const number = latest.installmentNumber! + ahead;
    if (ahead <= 0 || number > latest.installmentCount! || numbers.has(number) || last < shiftMonth(current, -1)) return [];
    return [{
      ...latest,
      id: `projected:${latest.id}:${number}`,
      description: renumbered(latest.description, latest.installmentNumber!, latest.installmentCount!, number),
      date: dateInMonth(shiftMonth(latest.date.slice(0, 7), ahead), Number(latest.date.slice(8, 10))),
      invoiceMonth: month,
      installmentNumber: number,
      status: "planned" as const,
      billId: undefined,
      bankFee: undefined,
      projected: true,
    }];
  });
}
