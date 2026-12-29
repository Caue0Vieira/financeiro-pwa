/**
 * Installments still to come when the bank only sends the current one ("3 de 10"): worked out for
 * the screens of what is ahead. Never stored and never part of a total; the real one, once it
 * arrives, takes its place.
 */
import type { Entry } from "./contracts.ts";
import { dateInMonth, shiftMonth } from "./date.ts";

/** Cents installments of one purchase may differ by (rounding). */
const rounding = 5;
const monthNumber = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthOf = (entry: Entry) => entry.invoiceMonth ?? entry.date.slice(0, 7);
/** The purchase's text without the "3/10" the bank may put in it. */
const purchaseName = (description: string) => description.toLocaleLowerCase("pt-BR")
  .replace(/\b(parc(ela)?\.?\s*)?\d{1,2}\s*(\/|de)\s*\d{1,2}\b/g, "").replace(/\s+/g, " ").trim();

type Purchase = { start: number; amount: number; numbers: Set<number>; latest: Entry };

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
    // A closing day that shifts can move one installment by a month.
    const purchase = same.find((item) => !item.numbers.has(number) && Math.abs(item.start - start) <= 1
      && Math.abs(item.amount - entry.amount) <= rounding);
    if (purchase) {
      purchase.numbers.add(number);
      if (number >= purchase.latest.installmentNumber!) Object.assign(purchase, { latest: entry, start, amount: entry.amount });
    } else same.push({ start, amount: entry.amount, numbers: new Set([number]), latest: entry });
  }
  return [...purchases.values()].flat().flatMap(({ latest }) => {
    const last = monthOf(latest);
    const ahead = monthNumber(month) - monthNumber(last);
    const number = latest.installmentNumber! + ahead;
    if (ahead <= 0 || number > latest.installmentCount! || last < shiftMonth(current, -1)) return [];
    return [{
      ...latest,
      id: `projected:${latest.id}:${number}`,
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
