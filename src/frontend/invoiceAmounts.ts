import type { Invoice } from "../contracts.ts";

/**
 * Total, paid and still to pay of one invoice. The bank's bill total wins over the sum of the
 * purchases. "Paid" is the greater of what the app linked and what the bank reports, never the sum:
 * both are about the same money.
 */
export function invoiceAmounts(invoice: Pick<Invoice, "total" | "paid" | "bill">) {
  const total = invoice.bill?.total ?? invoice.total;
  const paid = Math.max(invoice.paid, invoice.bill?.paid ?? 0);
  return { total, paid, left: Math.max(total - paid, 0) };
}

/** The invoices of a month that have a value, what is left of them and what was already paid. */
export function invoicesSummary<T extends Pick<Invoice, "total" | "paid" | "bill">>(invoices: T[]) {
  const valued = invoices.filter((invoice) => {
    const { total, paid } = invoiceAmounts(invoice);
    return total !== 0 || paid !== 0;
  });
  const sum = (key: "left" | "paid") => valued.reduce((value, invoice) => value + invoiceAmounts(invoice)[key], 0);
  return { valued, left: sum("left"), paid: sum("paid") };
}
