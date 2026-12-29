import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantFacts } from "../frontend/assistantContext.ts";
import { billSituation, costsByBank } from "../frontend/bill.ts";
import { selectInvoiceAlerts } from "../frontend/invoiceAlerts.ts";
import { invoiceAmounts, linkable, spareLinks } from "../frontend/invoiceAmounts.ts";
import { matchLeft, paidBills, paidByItself, receiptTitle } from "../frontend/numbers.ts";
import { financialSummary } from "../frontend/purchase.ts";
import { createDemoService } from "./demo.ts";
import { withBankGap } from "./invoices.ts";

const today = "2026-12-29";
const invoice = (fields) => ({
  cardId: "c", month: "2026-12", closingDate: "2026-12-03", dueDate: "2026-12-10", adjusted: false, total: 128437, paid: 0, bill: null, ...fields,
});
const bill = (total, paid = null) => ({ id: "b", cardId: "c", month: "2026-12", dueDate: "2026-12-10", total, minimumPayment: null, financeCharges: [], paid });

/** A payment of R$ 1.335,10 with only the purchases linked, on a bill of R$ 1.335,10. */
const covered = invoice({ paid: 128437, bill: bill(133510), linkLimit: 133510, spare: [{ paymentId: "p", amount: 5073 }] });

test("a difference the linked payment still covers is unconfirmed, never a debt or overdue", () => {
  assert.deepEqual(invoiceAmounts(covered), { total: 133510, paid: 128437, left: 0, unconfirmed: 5073 });
  const screen = billSituation(covered, today);
  assert.deepEqual([screen.paid, screen.unsure, screen.chip.text], [false, true, "Sem confirmação"]);
  assert.deepEqual(selectInvoiceAlerts([{ ...covered, dueDate: "2026-12-28" }], today), []);
  assert.deepEqual(spareLinks(covered), [{ type: "settleInvoice", paymentId: "p", cardId: "c", month: "2026-12", amount: 5073 }]);
  // The free balance does not cover it: it is owed.
  assert.equal(invoiceAmounts({ ...covered, spare: [{ paymentId: "p", amount: 5072 }] }).left, 5073);
  // Two payments can cover it together.
  assert.deepEqual(spareLinks({ ...covered, spare: [{ paymentId: "p", amount: 5000 }, { paymentId: "q", amount: 900 }] })
    .map(({ paymentId, amount }) => [paymentId, amount]), [["p", 5000], ["q", 73]]);
});

test("the app only offers what the server accepts, before and after the migration", async () => {
  const links = [{ card_id: "c", transaction_id: "p" }];
  const db = (limit) => ({
    rpc: async () => (limit === null ? { data: null, error: { code: "PGRST202" } } : { data: limit, error: null }),
    from: (table) => ({ select: () => ({ in: async () => ({ error: null, data: table === "invoice_payments"
      ? [{ transaction_id: "p", invoice_id: "i" }]
      : [{ id: "p", amount_cents: "-133510", allocated_amount_cents: "128437" }] }) }) }),
  });
  const [after] = await withBankGap(db(133510), [invoice({ paid: 128437, bill: bill(133510) })], links);
  assert.deepEqual([after.linkLimit, after.spare, linkable(after)], [133510, [{ paymentId: "p", amount: 5073 }], 5073]);
  // Before the migration the screen still says "Sem confirmação"; it offers nothing the server would refuse.
  const [before] = await withBankGap(db(null), [invoice({ paid: 128437, bill: bill(133510) })], links);
  assert.deepEqual([invoiceAmounts(before).unconfirmed, linkable(before), spareLinks(before)], [5073, 0, []]);
  const [untouched] = await withBankGap(db(null), [invoice({ paid: 0, bill: bill(133510) })], []);
  assert.deepEqual([untouched.linkLimit, linkable(untouched)], [128437, 128437]);
  // No bill above the purchases: nothing else is asked.
  const plain = [invoice({ bill: bill(128437) }), invoice({})];
  assert.deepEqual(await withBankGap({}, plain, links), plain);
});

/** A payment of R$ 2.000,00 linked to two invoices: R$ 1.000,00 and R$ 700,00 of purchases, R$ 300,00 free. */
const split = (links, fail) => ({
  rpc: async (_name, { p_card_id }) => ({ data: p_card_id === "c" ? 130000 : 100000, error: null }),
  from: (table) => ({ select: () => ({ in: async () => (table === "invoice_payments"
    ? { data: fail ? null : links, error: fail ? { code: "XX000" } : null }
    : { data: [{ id: "p", amount_cents: "-200000", allocated_amount_cents: "170000" }], error: null }) }) }),
});
const linkRow = (invoice_id) => ({ transaction_id: "p", invoice_id });

test("a payment linked to two invoices covers neither: the same money is not counted twice", async () => {
  const two = [invoice({ total: 100000, paid: 100000, bill: bill(130000) }), invoice({ cardId: "d", total: 70000, paid: 70000, bill: { ...bill(100000), cardId: "d" } })];
  const links = [{ card_id: "c", transaction_id: "p" }, { card_id: "d", transaction_id: "p" }];
  const same = await withBankGap(split([linkRow("i1"), linkRow("i2")]), two, links);
  assert.deepEqual(same.map((item) => [invoiceAmounts(item).left, invoiceAmounts(item).unconfirmed]), [[30000, 0], [30000, 0]]);
  for (const item of same) assert.notEqual(billSituation(item, today).chip.text, "Sem confirmação");
  assert.deepEqual(same.flatMap(spareLinks), []);
  // The other invoice is of another month, not in this reading.
  const [other] = await withBankGap(split([linkRow("i1"), linkRow("last-month")]), [two[0]], links);
  assert.deepEqual([invoiceAmounts(other).left, invoiceAmounts(other).unconfirmed, spareLinks(other)], [30000, 0, []]);
  // Not knowing whether there is another link is the same as not having the balance.
  const [unknown] = await withBankGap(split([], true), [two[0]], links);
  assert.deepEqual([invoiceAmounts(unknown).left, invoiceAmounts(unknown).unconfirmed], [30000, 0]);
  // Linked to this invoice only (even twice), it still covers.
  const [one] = await withBankGap(split([linkRow("i1"), linkRow("i1")]), [two[0]], links);
  assert.deepEqual([invoiceAmounts(one).left, invoiceAmounts(one).unconfirmed], [0, 30000]);
});

const demo = async (fields) => ({ ...await createDemoService().dashboard("2026-12"), month: "2026-12", matches: [],
  cards: [{ id: "c", name: "Cartão Exemplo", dueDay: 10, closingDay: 3 }], ...fields });

test("invoices that did not load are not listed to the assistant, not even a paid one", async () => {
  const data = await demo({ invoices: [invoice({ total: 93210 })], failedParts: ["invoices"] });
  for (const text of [assistantFacts(data, ["bills", "budget"]), financialSummary(data)]) {
    assert.doesNotMatch(text, /932,10/);
    assert.match(text, /não carregaram/);
    assert.match(text, /sem as faturas/);
  }
});

test("a partly paid invoice is not called paid in the receipt, the paid list or the count", async () => {
  const match = { id: "m", kind: "invoice_payment", status: "applied", cardId: "c", month: "2026-12", reason: "near",
    createdAt: today, entry: { id: "t", date: "2026-12-09", description: "Pagamento de fatura", amount: -97000, accountId: "a" } };
  const part = await demo({ invoices: [invoice({ total: 100000, paid: 97000 })], matches: [match], recurrences: [], upcoming: [] });
  assert.equal(matchLeft(part, match), 3000);
  assert.equal(receiptTitle(part, match), "Fatura Cartão Exemplo: paga em parte");
  assert.deepEqual(paidBills(part).map(({ partial }) => partial), [true]);
  assert.equal(paidByItself(part), 0);
  const full = { ...part, invoices: [invoice({ total: 97000, paid: 97000 })] };
  assert.equal(receiptTitle(full, match), "Fatura Cartão Exemplo está paga");
  assert.equal(paidByItself(full), 1);
  // Another month's invoice is not at hand: the title claims nothing.
  assert.equal(receiptTitle(part, { ...match, month: "2026-11" }), "Pagamento da Fatura Cartão Exemplo");
});

test("a card with no purchases and no bank number is not asked whether it was paid", () => {
  const screen = billSituation(invoice({ total: 0 }), today);
  assert.deepEqual([screen.unsure, screen.empty, screen.chip.text], [false, true, "Sem valor a pagar"]);
});

test("an overdue invoice without the bank's number says the same on its screen and on Home", () => {
  const late = invoice({ dueDate: "2026-12-26" });
  assert.equal(billSituation(late, today).chip.text, "Sem confirmação");
  assert.equal(selectInvoiceAlerts([late], today)[0].unsure, true);
  assert.equal(selectInvoiceAlerts([invoice({ dueDate: "2026-12-30" })], today)[0].unsure, false);
});

test("a marked charge of an invoice whose bill lists charges is not counted twice", () => {
  const cards = [{ id: "c", accountId: "a" }];
  const charged = { ...bill(133510), financeCharges: [{ kind: "interest", amount: 3840 }] };
  // The bank did not link the entry to the bill.
  const fee = { id: "f", cardId: "c", invoiceMonth: "2026-12", date: "2026-11-30", amount: -3840, kind: "expense", bankFee: "interest" };
  assert.deepEqual(costsByBank([charged], [fee], cards), [{ accountId: "a", amount: 3840 }]);
  // A bill that lists no charge, another month and an account fee still count once.
  assert.deepEqual(costsByBank([bill(133510)], [fee], cards), [{ accountId: "a", amount: 3840 }]);
  assert.deepEqual(costsByBank([charged], [{ ...fee, invoiceMonth: "2026-11" }], cards), [{ accountId: "a", amount: 7680 }]);
  assert.deepEqual(costsByBank([charged], [{ ...fee, cardId: undefined, accountId: "a" }], cards), [{ accountId: "a", amount: 7680 }]);
  // Each side may name a late payment its own way; an annual fee is not one of them.
  assert.deepEqual(costsByBank([charged], [{ ...fee, bankFee: "late_fee" }], cards), [{ accountId: "a", amount: 3840 }]);
  const annual = { ...fee, bankFee: "fee", amount: -1500 };
  assert.deepEqual(costsByBank([charged], [annual], cards), [{ accountId: "a", amount: 5340 }]);
  for (const kind of ["fee", "other"]) {
    const listed = { ...charged, financeCharges: [{ kind, amount: 1500 }] };
    assert.deepEqual(costsByBank([listed], [annual], cards), [{ accountId: "a", amount: 1500 }]);
  }
});

test("only a charge of the same value as a line of the bill is left out, one line for one entry", () => {
  const cards = [{ id: "c", accountId: "a" }];
  const charged = { ...bill(133510), financeCharges: [{ kind: "interest", amount: 3800 }] };
  const entry = (id, amount, extra) => ({ id, cardId: "c", invoiceMonth: "2026-12", date: "2026-11-30", amount, kind: "expense", bankFee: "interest", ...extra });
  const total = (entries) => costsByBank([charged], entries, cards)[0].amount;
  assert.equal(total([entry("same", -3800)]), 3800);
  // The IOF of a purchase abroad, an annual fee and a withdrawal fee are costs of their own.
  assert.equal(total([entry("iof", -612, { bankFee: "iof" })]), 4412);
  assert.equal(total([entry("same", -3800), entry("iof", -612, { bankFee: "iof" }), entry("linked", -900, { billId: "b" })]), 5312);
  // Two entries of the same value and one line: only one of them is that line.
  assert.equal(total([entry("one", -3800), entry("two", -3800)]), 7600);
  // The entry the bank linked to the bill takes its line first.
  assert.equal(total([entry("loose", -3800), entry("linked", -3800, { billId: "b" })]), 7600);
});

test("entries that together make a line of the bill are that line, not another cost", () => {
  const cards = [{ id: "c", accountId: "a" }];
  const listed = (...charges) => ({ ...bill(133510), financeCharges: charges.map(([kind, amount]) => ({ kind, amount })) });
  const entry = (id, amount, extra) => ({ id, cardId: "c", invoiceMonth: "2026-12", date: "2026-11-30", amount, kind: "expense", bankFee: "fee", ...extra });
  const total = (charged, entries) => costsByBank([charged], entries, cards)[0]?.amount ?? 0;
  const iof = listed(["iof", 710]);
  // The bank calls them a fee and the bill calls the line IOF.
  assert.equal(total(iof, [entry("one", -500), entry("two", -210)]), 710);
  assert.equal(total(iof, [entry("one", -500, { bankFee: "iof" }), entry("two", -210, { bankFee: "iof" })]), 710);
  assert.equal(total(iof, [entry("one", -500, { billId: "b" }), entry("two", -210)]), 710);
  // One cent of difference per line is rounding; two are not.
  assert.equal(total(iof, [entry("one", -500), entry("two", -211)]), 710);
  assert.equal(total(iof, [entry("one", -709)]), 710);
  assert.equal(total(iof, [entry("one", -500), entry("two", -212)]), 1422);
  assert.equal(total(listed(["iof", 300], ["fee", 410]), [entry("one", -501), entry("two", -211)]), 710);
  // Interest listed and an IOF that is not: a cost of its own, with or without the interest entry.
  const interest = listed(["interest", 3800]);
  const outside = entry("iof", -612, { bankFee: "iof" });
  assert.equal(total(interest, [outside]), 4412);
  assert.equal(total(interest, [entry("interest", -3800, { bankFee: "interest" }), outside]), 4412);
  // A split line beside another line nobody marked.
  assert.equal(total(listed(["interest", 3800], ["iof", 710]), [entry("one", -500, { bankFee: "iof" }), entry("two", -210, { bankFee: "iof" })]), 4510);
  // A charge given back still comes out of the total.
  assert.equal(total(iof, [entry("one", -500), entry("two", -210), entry("back", 710)]), 0);
  // Entries of another invoice or of the account never make up this one's line.
  assert.equal(total(iof, [entry("one", -500), entry("two", -210, { invoiceMonth: "2026-11" })]), 1420);
  assert.equal(total(iof, [entry("one", -500), entry("two", -210, { cardId: undefined, accountId: "a" })]), 1420);
});
