import type { Entry, Recurrence } from "../../contracts.ts";
import { shiftMonth } from "../../date.ts";
import { billKey } from "../../detected.ts";
import { merchantKey } from "../../subscriptions.ts";
import { spendingByStore } from "./stores.ts";

/** The bills the app already knows, to keep them out of "shops". */
export const billKeys = (recurrences: Recurrence[]) =>
  new Set(recurrences.filter((rule) => rule.kind === "expense").map((rule) => merchantKey(rule.description)).filter(Boolean));

/** Who is paid by the fixed bills the app found at the bank by itself. */
export const billPayees = (recurrences: Recurrence[]) => new Set(recurrences.flatMap(({ detected }) =>
  detected?.key.startsWith("fixa:out:") ? [detected.key.slice("fixa:out:".length).split("#")[0]] : []));

const plain = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** A purchase (or its refund): fixed bills, transfers to people and bank fees are not. */
export function isPurchase(entry: Entry, bills: ReadonlySet<string> = new Set()) {
  if (entry.status !== "confirmed" || entry.projected || entry.bankFee) return false;
  if (entry.kind !== "expense" && entry.kind !== "refund") return false;
  if (entry.cardId) return true;
  if (entry.recurrenceId || bills.has(merchantKey(entry.description))) return false;
  if (entry.category === "Moradia" || entry.category === "Tarifas e impostos") return false;
  const unsorted = !entry.category || entry.category === "Sem categoria" || entry.category === "Transferências";
  return !(unsorted && /\b(pix|ted|doc|transf\w*|boleto)\b/.test(plain(entry.description)));
}

/** The month's shops, and whether the month before is here to compare with. */
export function monthStores(entries: Entry[], recurrences: Recurrence[], month: string, today: string) {
  const bills = billKeys(recurrences);
  const payees = billPayees(recurrences);
  const purchases = entries.filter((entry) => isPurchase(entry, bills) && (entry.cardId || !payees.has(billKey(entry.description))));
  // The month before has to be here from its first days, or "a mais" would be invented.
  const compared = entries.some((entry) => entry.date <= `${shiftMonth(month, -1)}-03`);
  return { ...spendingByStore(purchases, month, today), purchases, compared };
}

export type MonthStores = ReturnType<typeof monthStores>;
