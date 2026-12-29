import type { BankFeeKind, CardBill, Entry, Invoice } from '../contracts.ts';
import { invoiceAmounts } from './invoiceAmounts.ts';

/** What the "Fatura do banco" screen shows of one invoice; amounts in cents. */
export function billSituation(invoice: Invoice, today: string) {
  const official = invoice.bill ?? null;
  const { total, paid: paidAmount, left, unconfirmed } = invoiceAmounts(invoice);
  const { dueDate } = invoice; // already the adjusted, bank's or card's date (buildInvoices)
  const paid = total > 0 && left === 0 && unconfirmed === 0;
  const open = !official && Boolean(invoice.closingDate && invoice.closingDate >= today);
  // Nothing was bought and the bank sent no number: there is nothing to be paid or not.
  const empty = total <= 0 && paidAmount === 0;
  // The app just doesn't know: the linked payment may cover the difference the bank charged, or
  // there is no number from the bank, no payment linked and the due date has passed.
  const unsure = unconfirmed > 0
    || (!official && !open && !empty && invoice.paid === 0 && Boolean(dueDate && dueDate < today));
  return { official, total, paidAmount, left, unconfirmed, dueDate, paid, open, empty, unsure, chip: chip() };

  function chip(): { text: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' } {
    if (paid) return { text: 'Paga', tone: 'ok' };
    if (unsure) return { text: 'Sem confirmação', tone: 'neutral' };
    if (open) return { text: 'Fatura aberta', tone: 'warn' };
    if (empty) return { text: 'Sem valor a pagar', tone: 'neutral' };
    if (!dueDate) return { text: 'A pagar', tone: 'warn' };
    const days = Math.round((Date.parse(`${dueDate}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
    if (days < 0) return { text: `Venceu há ${-days} ${days === -1 ? 'dia' : 'dias'}`, tone: 'danger' };
    if (days === 0) return { text: 'Vence hoje', tone: 'warn' };
    return { text: days === 1 ? 'Vence amanhã' : `Vence em ${days} dias`, tone: 'warn' };
  }
}

export const feeLabel: Record<BankFeeKind, string> = {
  interest: 'Juros', iof: 'IOF', late_fee: 'Multa por atraso', fee: 'Tarifa', other: 'Outros encargos',
};

/**
 * "Custo do banco" of one bill. Zero only when the bank says there are no charges: without the bill
 * ('pending') or without the information ('unknown') there is no number to show.
 */
export function billCosts(bill: CardBill | null | undefined) {
  if (!bill) return { state: 'pending' as const };
  if (!bill.financeCharges) return { state: 'unknown' as const };
  const lines = bill.financeCharges.filter((line) => line.amount !== 0);
  const total = lines.reduce((sum, line) => sum + line.amount, 0);
  return lines.length ? { state: 'charged' as const, lines, total } : { state: 'none' as const };
}

/**
 * What each bank charged, from the bills and from the entries the bank marks as charges. A charge is
 * never counted twice. First one line for one entry of the same value. Then what is left of one
 * invoice: the bank may split a line into several entries, so entries of one kind whose sum is the sum
 * of the lines still unmatched (1 cent per line) are those lines. Anything else is a cost of its own.
 */
export function costsByBank(bills: CardBill[], entries: Entry[], cards: { id: string; accountId?: string }[]) {
  const totals = new Map<string, number>();
  const bankOf = (cardId?: string, accountId?: string) => cards.find((card) => card.id === cardId)?.accountId ?? accountId ?? cardId;
  const add = (bank: string | undefined, amount: number) => {
    if (bank) totals.set(bank, (totals.get(bank) ?? 0) + amount);
  };
  // The charges each bill lists, taken one at a time by the entry that is the same charge. Interest,
  // IOF and late fee are named differently by each side, so they count as one family; a line the
  // bank does not name ("other") may be anything.
  const family = (kind: string) => kind === "fee" || kind === "other" ? kind : "debt";
  const lines: { bill: string; own: string; kind: string; family: string; amount: number; taken?: boolean }[] = [];
  const informed = new Map<string, string>(); // bill that lists its charges -> its card and month
  for (const bill of bills) {
    if (!bill.financeCharges) continue;
    const own = `${bill.cardId}:${bill.month}`;
    informed.set(bill.id, own);
    for (const line of bill.financeCharges) {
      if (line.amount !== 0) lines.push({ bill: bill.id, own, kind: line.kind, family: family(line.kind), amount: line.amount });
    }
    add(bankOf(bill.cardId), bill.financeCharges.reduce((sum, line) => sum + line.amount, 0));
  }
  const take = (same: (line: (typeof lines)[number]) => boolean) => {
    const line = lines.find((item) => !item.taken && same(item));
    if (line) line.taken = true;
    return Boolean(line);
  };
  const linked = (entry: Entry) => Boolean(entry.billId && informed.has(entry.billId));
  // The entries the bank linked to a bill go first: they know which line is theirs.
  const marked = entries.filter((entry) => entry.bankFee).sort((a, b) => Number(linked(b)) - Number(linked(a)));
  const ownOf = (entry: Entry) => linked(entry) ? informed.get(entry.billId!)
    : entry.cardId ? `${entry.cardId}:${entry.invoiceMonth ?? entry.date.slice(0, 7)}` : undefined;
  // Charges that found no line of their own, by invoice and kind.
  const loose = new Map<string, { own: string; kind: BankFeeKind; list: Entry[] }>();
  for (const entry of marked) {
    // A charge is money out (negative); the bill writes it as a positive line.
    const value = -entry.amount;
    const own = ownOf(entry);
    if (linked(entry)) {
      if (take((line) => line.bill === entry.billId && line.amount === value)) continue;
    } else if (own) {
      const names = entry.bankFee === "other" ? ["debt", "fee", "other"] : [family(entry.bankFee!), "other"];
      if (take((line) => line.own === own && line.amount === value && names.includes(line.family))) continue;
    }
    // A refunded charge comes back and always lowers the total.
    if (!own || value <= 0) {
      add(bankOf(entry.cardId, entry.accountId), value);
      continue;
    }
    const key = `${own}:${entry.bankFee}`;
    const group = loose.get(key) ?? { own, kind: entry.bankFee!, list: [] };
    group.list.push(entry);
    loose.set(key, group);
  }
  for (const { own, kind, list } of loose.values()) {
    const sum = list.reduce((total, entry) => total - entry.amount, 0);
    const open = lines.filter((line) => !line.taken && line.own === own && line.amount > 0);
    // Lines of the same kind first, then of the same family, then all that are left.
    const found = [open.filter((line) => line.kind === kind), open.filter((line) => line.family === family(kind)), open]
      .find((set) => set.length && Math.abs(set.reduce((total, line) => total + line.amount, 0) - sum) <= set.length);
    if (found) for (const line of found) line.taken = true;
    else for (const entry of list) add(bankOf(entry.cardId, entry.accountId), -entry.amount);
  }
  return [...totals].map(([accountId, amount]) => ({ accountId, amount }))
    .filter((item) => item.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

/** The purchases that make up one invoice, newest first. */
export function billPurchases(entries: Entry[], cardId: string, month: string) {
  return entries
    .filter((entry) => entry.cardId === cardId && (entry.invoiceMonth ?? entry.date.slice(0, 7)) === month
      && (entry.kind === 'expense' || entry.kind === 'refund'))
    .sort((a, b) => b.date.localeCompare(a.date));
}
