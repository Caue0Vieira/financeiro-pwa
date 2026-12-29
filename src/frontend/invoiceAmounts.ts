import type { Invoice } from "../contracts.ts";

type Amounts = Pick<Invoice, "total" | "paid" | "bill" | "spare">;

/**
 * Total, paid and still to pay of one invoice. The bank's bill total wins over the sum of the
 * purchases. "Paid" is the greater of what the app linked and what the bank reports, never the sum:
 * both are about the same money. A difference that the linked payment still covers is not a debt:
 * it may be paid already, so it is `unconfirmed` and not `left`.
 */
export function invoiceAmounts(invoice: Amounts) {
  const total = invoice.bill?.total ?? invoice.total;
  const paid = Math.max(invoice.paid, invoice.bill?.paid ?? 0);
  const rest = Math.max(total - paid, 0);
  const covered = rest > 0 && (invoice.spare ?? []).reduce((sum, item) => sum + item.amount, 0) >= rest;
  return { total, paid, left: covered ? 0 : rest, unconfirmed: covered ? rest : 0 };
}

/** How much more the server accepts to link to this invoice. */
export const linkable = (invoice: Pick<Invoice, "total" | "paid" | "bill" | "linkLimit">) =>
  Math.max((invoice.linkLimit ?? Math.max(invoice.total, invoice.bill?.total ?? 0)) - invoice.paid, 0);

/** The links that settle the unconfirmed difference with what the linked payments still have free. */
export function spareLinks(invoice: Amounts & Pick<Invoice, "cardId" | "month" | "linkLimit">) {
  let open = Math.min(invoiceAmounts(invoice).unconfirmed, linkable(invoice));
  return (invoice.spare ?? []).flatMap(({ paymentId, amount: free }) => {
    const amount = Math.min(free, open);
    open -= amount;
    return amount > 0
      ? [{ type: "settleInvoice" as const, paymentId, cardId: invoice.cardId, month: invoice.month, amount }]
      : [];
  });
}

/** The invoices of a month that have a value, what is left of them and what was already paid. */
export function invoicesSummary<T extends Amounts>(invoices: T[]) {
  const valued = invoices.filter((invoice) => {
    const { total, paid } = invoiceAmounts(invoice);
    return total !== 0 || paid !== 0;
  });
  const sum = (key: "left" | "paid") => valued.reduce((value, invoice) => value + invoiceAmounts(invoice)[key], 0);
  return { valued, left: sum("left"), paid: sum("paid") };
}
