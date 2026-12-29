import type { BankFeeKind, CardBill, Entry, Invoice } from '../contracts.ts';
import { invoiceAmounts } from './invoiceAmounts.ts';

/** What the "Fatura do banco" screen shows of one invoice; amounts in cents. */
export function billSituation(invoice: Invoice, today: string) {
  const official = invoice.bill ?? null;
  const { total, paid: paidAmount, left } = invoiceAmounts(invoice);
  const dueDate = official?.dueDate ?? invoice.dueDate;
  const paid = total > 0 && left === 0;
  const open = !official && Boolean(invoice.closingDate && invoice.closingDate >= today);
  // No number from the bank and no payment linked: after the due date the app just doesn't know.
  const unsure = !official && !open && !paid && invoice.paid === 0 && Boolean(dueDate && dueDate < today);
  return { official, total, paidAmount, left, dueDate, paid, open, unsure, chip: chip() };

  function chip(): { text: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' } {
    if (paid) return { text: 'Paga', tone: 'ok' };
    if (unsure) return { text: 'Sem confirmação', tone: 'neutral' };
    if (open) return { text: 'Fatura aberta', tone: 'warn' };
    if (!dueDate) return { text: 'A pagar', tone: 'warn' };
    const days = Math.round((Date.parse(`${dueDate}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
    if (days < 0) return { text: `Venceu há ${-days} ${days === -1 ? 'dia' : 'dias'}`, tone: 'danger' };
    if (days === 0) return { text: 'Vence hoje', tone: 'warn' };
    return { text: days === 1 ? 'Vence amanhã' : `Vence em ${days} dias`, tone: 'warn' };
  }
}

/**
 * A connected card whose bank was read and never sent a bill (cards.bills_read_at is empty). Without
 * the column (undefined) or before the first read there is no telling.
 */
export const sendsNoBill = (card: { connected?: boolean; billsReadAt?: string | null; closingDaySource?: string | null }) =>
  Boolean(card.connected && card.billsReadAt === null && card.closingDaySource);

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
 * never counted twice: when a bill informs its charges, the marked entries of that bill are ignored.
 */
export function costsByBank(bills: CardBill[], entries: Entry[], cards: { id: string; accountId?: string }[]) {
  const totals = new Map<string, number>();
  const bankOf = (cardId?: string, accountId?: string) => cards.find((card) => card.id === cardId)?.accountId ?? accountId ?? cardId;
  const add = (bank: string | undefined, amount: number) => {
    if (bank) totals.set(bank, (totals.get(bank) ?? 0) + amount);
  };
  const informed = new Set<string>();
  for (const bill of bills) {
    if (!bill.financeCharges) continue;
    informed.add(bill.id);
    add(bankOf(bill.cardId), bill.financeCharges.reduce((sum, line) => sum + line.amount, 0));
  }
  for (const entry of entries) {
    if (!entry.bankFee || (entry.billId && informed.has(entry.billId))) continue;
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
