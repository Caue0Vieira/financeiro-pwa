import assert from "node:assert/strict";
import { test } from "node:test";
import { datesCross } from "../date.ts";
import { invoiceAlertMonths, selectInvoiceAlerts } from "./invoiceAlerts.ts";

test("invoice reminders carry balances across the month boundary", () => {
  const today = "2026-11-30";
  assert.deepEqual(invoiceAlertMonths(today), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(invoiceAlertMonths("2026-12-01"), ["2026-10", "2026-11", "2026-12"]);

  const invoice = (cardId, dueDate, total, paid = 0) => ({
    cardId, month: dueDate?.slice(0, 7) ?? "2026-11", dueDate, total, paid,
  });
  const alerts = selectInvoiceAlerts([
    invoice("last-day", "2026-12-07", 2000),
    invoice("after-window", "2026-12-08", 2000),
    invoice("partial-payment", "2026-11-29", 10000, 3500),
    invoice("already-paid", "2026-11-30", 3000, 3000),
    invoice("no-due-day", null, 3000),
    invoice("older", "2026-11-22", 4000),
  ], today);

  assert.deepEqual(alerts, [
    { cardId: "partial-payment", month: "2026-11", dueDate: "2026-11-29", remaining: 6500, total: 10000, paid: 3500, unsure: false },
    { cardId: "last-day", month: "2026-12", dueDate: "2026-12-07", remaining: 2000, total: 2000, paid: 0, unsure: false },
  ]);
});

test("a reminder stays while its due date is near, whatever month the invoice belongs to", () => {
  const invoice = (month, dueDate) => ({ cardId: "c", month, dueDate, total: 1000, paid: 0 });
  // [today, invoice month, due date]: postponed into the next month; no usual day, overdue last month;
  // no usual day, first invoice only next month.
  for (const [today, month, dueDate] of [
    ["2027-01-10", "2026-12", "2027-01-04"], ["2027-01-02", "2026-12", "2026-12-28"], ["2026-12-29", "2027-01", "2027-01-03"],
  ]) {
    assert.ok(invoiceAlertMonths(today).includes(month), today);
    assert.equal(selectInvoiceAlerts([invoice(month, dueDate)], today).length, 1, today);
  }
  // Looking one month further back brings no old reminder.
  assert.deepEqual(selectInvoiceAlerts([invoice("2026-11", "2026-11-28")], "2026-12-29"), []);
});

test("an invoice cannot be saved closing after it is due", () => {
  assert.equal(datesCross("2027-01-05", "2026-12-31", "2026-12-31"), true);
  assert.equal(datesCross("2026-12-31", "2026-12-31"), true);
  // The bank's own due date on the closing day is what the bank says.
  assert.equal(datesCross("2026-12-23", "2026-12-23", "2026-12-23"), false);
  assert.equal(datesCross("2026-12-23", "2026-12-31"), false);
  assert.equal(datesCross("", "2026-12-31"), false);
});
