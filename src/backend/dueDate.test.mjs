import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantFacts } from "../frontend/assistantContext.ts";
import { billSituation } from "../frontend/bill.ts";
import { selectInvoiceAlerts } from "../frontend/invoiceAlerts.ts";
import { financialSummary } from "../frontend/purchase.ts";
import { createDemoService } from "./demo.ts";
import { buildInvoices } from "./invoices.ts";

const today = "2026-12-05";
const card = (id) => ({ id, closing_day: 1, due_day: 6, archived: false });
const bill = (cardId) => ({ id: cardId, cardId, month: "2026-12", dueDate: "2026-12-10", total: 20000, paid: null });

test("an invoice is due on the same day everywhere: the person's adjustment, then the bank, then the card", async () => {
  const invoices = buildInvoices({
    month: "2026-12",
    cards: ["adjusted", "bank", "card", "closing"].map(card),
    charges: ["adjusted", "bank", "card", "closing"].map((cardId) => ({ cardId, kind: "expense", amount: -20000 })),
    paid: new Map(),
    overrides: [
      { card_id: "adjusted", closing_on: null, due_on: "2026-12-08" },
      // Only the closing day adjusted: the bank still says when it is due.
      { card_id: "closing", closing_on: "2026-11-30", due_on: null },
    ],
    bills: [bill("adjusted"), bill("bank"), bill("closing")],
  });
  const expected = { adjusted: "2026-12-08", bank: "2026-12-10", card: "2026-12-06", closing: "2026-12-10" };

  const data = { ...await createDemoService().dashboard("2026-12"), month: "2026-12", invoices,
    cards: Object.keys(expected).map((id) => ({ id, name: `Cartão ${id}`, dueDay: 6, closingDay: 1 })) };
  const facts = assistantFacts(data, ["bills"]);
  const summary = financialSummary(data);
  const alerts = selectInvoiceAlerts(invoices, today);

  for (const invoice of invoices) {
    const due = expected[invoice.cardId];
    assert.equal(invoice.dueDate, due, `lists and Home card: ${invoice.cardId}`);
    assert.equal(billSituation(invoice, today).dueDate, due, `bill screen: ${invoice.cardId}`);
    assert.equal(alerts.find((alert) => alert.cardId === invoice.cardId).dueDate, due, `reminder and week review: ${invoice.cardId}`);
    assert.match(facts, new RegExp(`Cartão ${invoice.cardId}[^;|]*vence ${due}`), `assistant: ${invoice.cardId}`);
    assert.match(summary, new RegExp(`Cartão ${invoice.cardId} 2026-12 [^,]*,[\\d]{2} vence ${due}`), `assistant summary: ${invoice.cardId}`);
  }
  // "adjusted" stays the person's doing; the bank's date does not set it, nor change the month or the sum.
  assert.deepEqual(invoices.map(({ adjusted, month, total }) => [adjusted, month, total]),
    [true, false, false, true].map((adjusted) => [adjusted, "2026-12", 20000]));
});
