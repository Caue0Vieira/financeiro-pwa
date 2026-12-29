import assert from "node:assert/strict";
import { test } from "node:test";
import { billSituation } from "./bill.ts";
import { monthBreakdown } from "./commitments.ts";
import { selectInvoiceAlerts } from "./invoiceAlerts.ts";
import { invoiceAmounts, invoicesSummary } from "./invoiceAmounts.ts";

const today = "2026-12-05";
const invoice = (cardId, total, paid = 0, bankPaid) => ({
  cardId, month: "2026-12", closingDate: "2026-11-28", dueDate: "2026-12-10", adjusted: false, total, paid,
  bill: bankPaid === undefined ? null : { id: cardId, cardId, month: "2026-12", dueDate: "2026-12-10", total, paid: bankPaid },
});

// Each case: what is left and what counts as paid, in cents.
const cases = {
  "paid in two parts, not all of it": [invoice("parts", 150000, 40000 + 30000), 80000, 70000],
  "paid in two parts, in full": [invoice("twice", 50000, 30000 + 20000), 0, 50000],
  "paid only as the bank says": [invoice("bank", 70000, 0, 70000), 0, 70000],
  "paid more than the total": [invoice("over", 40000, 50000), 0, 50000],
  "not paid": [invoice("open", 80000), 80000, 0],
};

for (const [name, [item, left, paid]] of Object.entries(cases)) {
  test(`invoice ${name}: top, list, Home and bill screen agree`, () => {
    const top = monthBreakdown({ upcoming: [], invoices: [item] }).invoices;
    const list = invoicesSummary([item]);
    const home = selectInvoiceAlerts([item], today).reduce((sum, alert) => sum + alert.remaining, 0);
    const screen = billSituation(item, today);
    assert.deepEqual([top, list.left, invoiceAmounts(item).left, home, screen.left], [left, left, left, left, left]);
    assert.deepEqual([list.paid, screen.paidAmount], [paid, paid]);
    assert.equal(screen.paid, left === 0);
  });
}

test("the month's line adds up what is left and counts only invoices with a value", () => {
  const invoices = [...Object.values(cases).map(([item]) => item), invoice("empty", 0)];
  const list = invoicesSummary(invoices);
  assert.equal(list.valued.length, 5);
  assert.equal(list.left, 160000);
  assert.equal(list.paid, 240000);
  assert.equal(monthBreakdown({ upcoming: [], invoices }).invoices, list.left);
  assert.equal(selectInvoiceAlerts(invoices, today).reduce((sum, alert) => sum + alert.remaining, 0), list.left);
});
