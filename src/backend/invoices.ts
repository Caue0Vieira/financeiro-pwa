import type { SupabaseClient } from "@supabase/supabase-js";
import type { CardBill, DashboardPart, Entry, EntryKind, Invoice } from "../contracts";
import { invoiceDates, shiftMonth, todayInSaoPaulo } from "../date.ts";
import { invoiceAmounts } from "../frontend/invoiceAmounts.ts";
import { projectedInstallments } from "../installments.ts";
import { chargesInInvoice, type CardDays } from "../recurring.ts";
import { allRows } from "./investmentData.ts";

const firstDay = (month: string) => `${month.slice(0, 7)}-01`;

type CardRow = { id: string; closing_day: number | null; due_day: number | null; archived?: boolean };
type RuleRow = { id: string; starts_on: string; ends_on: string | null; day_of_month: number; card_id: string | null };
type RecordedRow = { recurring_rule_id: string; occurred_on: string; status: string };
type ChargeRow = { card_id: string; kind: EntryKind; amount_cents: number | string };
type PaidRow = { card_id: string; invoice_payments: { amount_cents: number | string; transaction_id: string }[] | null };
/** A payment linked to the month's invoice of a card. */
export type PaymentLink = { card_id: string; transaction_id: string };
export type DateOverride = { card_id: string; closing_on: string | null; due_on: string | null };

export type BillRow = {
  id: string; card_id: string; month: string; due_on: string; closing_on: string | null; total_cents: number | string;
  minimum_cents: number | string | null; finance_charges: CardBill["financeCharges"]; paid_cents: number | string | null;
};
export const billColumns = "id, card_id, month, due_on, closing_on, total_cents, minimum_cents, finance_charges, paid_cents";
export const billFromRow = (row: BillRow): CardBill => ({
  id: row.id,
  cardId: row.card_id,
  month: row.month.slice(0, 7),
  dueDate: row.due_on,
  closingDate: row.closing_on,
  total: Number(row.total_cents),
  minimumPayment: row.minimum_cents == null ? null : Number(row.minimum_cents),
  financeCharges: row.finance_charges,
  paid: row.paid_cents == null ? null : Number(row.paid_cents),
});

/** The banks' official invoices; null while the table doesn't exist (migration not applied). Any other failure throws. */
export async function loadBills(db: SupabaseClient): Promise<CardBill[] | null> {
  let missing = false;
  const rows = await allRows<BillRow>(async (from, to) => {
    const read = await db.from("card_bills").select(billColumns).order("card_id").order("id").range(from, to);
    if (!["42P01", "PGRST205"].includes(read.error?.code ?? "")) return read;
    missing = true;
    return { data: [], error: null };
  });
  return missing ? null : rows.map(billFromRow);
}

/**
 * The bills for a screen that shows the rest of the month anyway. When they could not be read, the
 * invoices are not to be trusted either (the bank's total and payments are missing): both parts failed.
 */
export const readBills = (db: SupabaseClient): Promise<{ bills: CardBill[] | null; failed: DashboardPart[] }> =>
  loadBills(db).then(
    (bills) => ({ bills, failed: [] }),
    () => ({ bills: null, failed: ["invoices", "bills"] }),
  );

/** What is still to pay on a month's invoices, by the same rule as each invoice on screen. */
export const invoicesToPay = (invoices: Invoice[]) => invoices.reduce((sum, invoice) => sum + invoiceAmounts(invoice).left, 0);

export const cardDaysOf = (cards: CardRow[]) => new Map<string, CardDays>(
  cards.map((card) => [card.id, { closingDay: card.closing_day ?? null, dueDay: card.due_day ?? null }]),
);

/** Card charges of recurring rules billed in `month`'s invoice and not recorded yet (`recorded` holds "rule:YYYY-MM"). */
export function pendingCardCharges<R extends RuleRow>(rules: R[], recorded: Set<string>, cardDays: Map<string, CardDays>, month: string) {
  return rules.flatMap((rule) => rule.card_id === null ? [] : chargesInInvoice(
    { startMonth: rule.starts_on, endMonth: rule.ends_on ?? undefined, day: rule.day_of_month },
    cardDays.get(rule.card_id),
    month.slice(0, 7),
  ).filter((date) => !recorded.has(`${rule.id}:${date.slice(0, 7)}`)).map((date) => ({ rule, date })));
}

type InstallmentRow = {
  id: string; card_id: string; occurred_on: string; description: string; amount_cents: number | string; kind: EntryKind; category: string;
  status: string; installment_number: number; installment_count: number; invoice_month: string;
};

/** The month's installments the bank hasn't sent yet (see projectedInstallments); none for a past month. */
export async function loadProjected(db: SupabaseClient, month: string): Promise<Entry[]> {
  const today = todayInSaoPaulo();
  if (month.slice(0, 7) < today.slice(0, 7)) return [];
  const since = firstDay(shiftMonth(today.slice(0, 7), -2));
  const rows = await allRows<InstallmentRow>((from, to) => db.from("transactions")
    .select("id, card_id, occurred_on, description, amount_cents, kind, category, status, installment_number, installment_count, invoice_month")
    .eq("source", "pluggy").gt("installment_count", 1).not("card_id", "is", null).neq("status", "review").gte("invoice_month", since)
    .order("id").range(from, to));
  return projectedInstallments(rows.map((row) => ({
    id: row.id, cardId: row.card_id, date: row.occurred_on, description: row.description, amount: Number(row.amount_cents), kind: row.kind,
    category: row.category, status: row.status === "planned" ? "planned" as const : "confirmed" as const, source: "pluggy" as Entry["source"],
    installmentNumber: row.installment_number, installmentCount: row.installment_count, invoiceMonth: row.invoice_month.slice(0, 7),
  })), month.slice(0, 7), today);
}

/** One invoice per card; an archived card only shows up while something was charged or paid. */
export function buildInvoices({ month, cards, charges, paid, overrides, bills, projected }: {
  month: string;
  cards: CardRow[];
  charges: { cardId?: string; kind: EntryKind; amount: number }[];
  /** Cents paid by card id. */
  paid: Map<string, number>;
  overrides: DateOverride[];
  bills?: CardBill[] | null;
  /** Installments still to come: added beside the total, never in it. */
  projected?: { cardId?: string; amount: number }[];
}): Invoice[] {
  return cards.flatMap((card) => {
    const own = charges.filter((charge) => charge.cardId === card.id && ["expense", "refund"].includes(charge.kind));
    const settled = paid.get(card.id) ?? 0;
    if (card.archived === true && own.length === 0 && settled === 0) return [];
    const override = overrides.find((dates) => dates.card_id === card.id);
    // Two bills in one month: the latest due.
    const bill = bills?.filter((item) => item.cardId === card.id && item.month === month.slice(0, 7))
      .sort((a, b) => b.dueDate.localeCompare(a.dueDate))[0];
    const ahead = -(projected ?? []).filter((item) => item.cardId === card.id).reduce((sum, item) => sum + item.amount, 0);
    const dates = invoiceDates(month, card.closing_day ?? null, card.due_day ?? null, {
      closingDate: override?.closing_on,
      dueDate: override?.due_on,
    });
    return [{
      cardId: card.id,
      month,
      ...dates,
      // Due date of an invoice, the same on every screen: the person's adjustment for the month,
      // then the bank's bill, then the card's day.
      dueDate: override?.due_on ?? bill?.dueDate ?? dates.dueDate,
      total: -own.reduce((sum, charge) => sum + charge.amount, 0),
      paid: settled,
      ...(bill && { bill }),
      ...(ahead && { projected: ahead }),
    }];
  });
}

/**
 * Where the bank charges more than the purchases: what the server accepts to link (before the
 * migration, still only the purchases) and what the payments already linked have free. A payment
 * linked to more than one invoice never counts as free: its balance would cover the same
 * difference on each. Not knowing is the same as not having it.
 */
export function withBankGap(db: SupabaseClient, invoices: Invoice[], links: PaymentLink[]): Promise<Invoice[]> {
  return Promise.all(invoices.map(async (invoice) => {
    if (!invoice.bill || invoice.bill.total <= invoice.total) return invoice;
    const limit = await db.rpc("invoice_link_limit", { p_card_id: invoice.cardId, p_month: firstDay(invoice.month) });
    const linkLimit = limit.error ? invoice.total : Number(limit.data);
    const ids = links.filter((link) => link.card_id === invoice.cardId).map((link) => link.transaction_id);
    if (!ids.length) return { ...invoice, linkLimit };
    const [read, used] = await Promise.all([
      db.from("transactions").select("id, amount_cents, allocated_amount_cents").in("id", ids),
      db.from("invoice_payments").select("transaction_id, invoice_id").in("transaction_id", ids),
    ]);
    if (read.error) throw read.error;
    if (used.error) return { ...invoice, linkLimit };
    const linked = new Map<string, Set<string>>();
    for (const row of used.data as { transaction_id: string; invoice_id: string }[]) {
      linked.set(row.transaction_id, (linked.get(row.transaction_id) ?? new Set()).add(row.invoice_id));
    }
    const spare = (read.data as { id: string; amount_cents: number | string; allocated_amount_cents: number | string | null }[])
      .filter((row) => linked.get(row.id)?.size === 1)
      .map((row) => ({ paymentId: row.id, amount: -Number(row.amount_cents) - Number(row.allocated_amount_cents ?? 0) }))
      .filter((item) => item.amount > 0);
    return { ...invoice, linkLimit, ...(spare.length && { spare }) };
  }));
}

/** Only the invoices of a month: the same figures as the dashboard's, without loading the rest of it. */
export async function loadInvoices(db: SupabaseClient, month: string): Promise<Invoice[]> {
  const start = firstDay(month);
  const next = firstDay(shiftMonth(month.slice(0, 7), 1));
  // A card charge can be billed up to two months after its date.
  const earliest = firstDay(shiftMonth(month.slice(0, 7), -2));
  const [cards, charges, rules, recordedRows, paid, dates, bills, projected] = await Promise.all([
    allRows<CardRow>((from, to) => db.from("cards").select("id, closing_day, due_day, archived").order("id").range(from, to)),
    allRows<ChargeRow>((from, to) => db.from("transactions").select("card_id, kind, amount_cents")
      .not("card_id", "is", null).neq("status", "review")
      .or(`invoice_month.eq.${start},and(invoice_month.is.null,occurred_on.gte.${start},occurred_on.lt.${next})`)
      .order("id").range(from, to)),
    allRows<RuleRow & Omit<ChargeRow, "card_id">>((from, to) => db.from("recurring_rules").select("id, starts_on, ends_on, day_of_month, card_id, kind, amount_cents")
      .not("card_id", "is", null).lt("starts_on", next).or(`ends_on.is.null,ends_on.gte.${earliest}`)
      .order("id").range(from, to)),
    allRows<RecordedRow>((from, to) => db.from("transactions").select("recurring_rule_id, occurred_on, status")
      .not("recurring_rule_id", "is", null).gte("occurred_on", earliest).lt("occurred_on", next)
      .order("id").range(from, to)),
    allRows<PaidRow>((from, to) => db.from("invoices").select("card_id, invoice_payments(amount_cents, transaction_id)")
      .eq("month", start).order("id").range(from, to)),
    db.from("card_invoice_dates").select("card_id, closing_on, due_on").eq("month", start),
    loadBills(db),
    loadProjected(db, month),
  ]);
  // Like the dashboard, a charge of this month still under review does not count as recorded.
  const recorded = new Set(recordedRows
    .filter((row) => row.occurred_on < start || row.status !== "review")
    .map((row) => `${row.recurring_rule_id}:${row.occurred_on.slice(0, 7)}`));
  return withBankGap(db, buildInvoices({
    month,
    cards,
    charges: [
      ...charges.map((row) => ({ cardId: row.card_id, kind: row.kind, amount: Number(row.amount_cents) })),
      ...pendingCardCharges(rules, recorded, cardDaysOf(cards), month)
        .map(({ rule }) => ({ cardId: rule.card_id!, kind: rule.kind, amount: Number(rule.amount_cents) })),
    ],
    paid: new Map(paid.map((row) => [row.card_id, (row.invoice_payments ?? []).reduce((sum, item) => sum + Number(item.amount_cents), 0)])),
    overrides: dates.error ? [] : dates.data as DateOverride[],
    bills,
    projected,
  }), paid.flatMap((row) => (row.invoice_payments ?? []).map(({ transaction_id }) => ({ card_id: row.card_id, transaction_id }))));
}
