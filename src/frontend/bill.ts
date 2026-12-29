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
 * never counted twice: when a bill informs its charges, the marked entries of that bill are ignored,
 * and so are those of the same card and month when it lists any charge.
 */
export function costsByBank(bills: CardBill[], entries: Entry[], cards: { id: string; accountId?: string }[]) {
  const totals = new Map<string, number>();
  const bankOf = (cardId?: string, accountId?: string) => cards.find((card) => card.id === cardId)?.accountId ?? accountId ?? cardId;
  const add = (bank: string | undefined, amount: number) => {
    if (bank) totals.set(bank, (totals.get(bank) ?? 0) + amount);
  };
  const informed = new Set<string>();
  // What each invoice's bill lists: a marked entry of the invoice may be one of those, linked or not.
  // Interest, IOF and late fee are named differently by each side, so they count as one family; a
  // line the bank does not name ("other") may be anything.
  const family = (kind: string) => kind === "fee" || kind === "other" ? kind : "debt";
  const charged = new Set<string>();
  for (const bill of bills) {
    if (!bill.financeCharges) continue;
    informed.add(bill.id);
    for (const line of bill.financeCharges) if (line.amount !== 0) charged.add(`${bill.cardId}:${bill.month}:${family(line.kind)}`);
    add(bankOf(bill.cardId), bill.financeCharges.reduce((sum, line) => sum + line.amount, 0));
  }
  for (const entry of entries) {
    if (!entry.bankFee || (entry.billId && informed.has(entry.billId))) continue;
    const own = `${entry.cardId}:${entry.invoiceMonth ?? entry.date.slice(0, 7)}`;
    const listed = entry.bankFee === "other" ? ["debt", "fee", "other"] : [family(entry.bankFee), "other"];
    if (entry.cardId && listed.some((name) => charged.has(`${own}:${name}`))) continue;
    // A charge is money out (negative); a refunded charge comes back and lowers the total.
    add(bankOf(entry.cardId, entry.accountId), -entry.amount);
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
