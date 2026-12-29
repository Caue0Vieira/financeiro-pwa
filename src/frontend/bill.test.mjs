import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billCosts, billPurchases, billSituation, costsByBank, sendsNoBill } from './bill.ts';
import { selectInvoiceAlerts } from './invoiceAlerts.ts';

const today = '2026-12-29';
const invoice = { cardId: 'c', month: '2026-12', closingDate: '2026-12-23', dueDate: '2026-12-30', adjusted: false, total: 100000, paid: 0 };
const bill = { id: 'b', cardId: 'c', month: '2026-12', dueDate: '2026-12-30', total: 128437, minimumPayment: 19266, financeCharges: [] };

test('the bank bill is the number shown; without it, the purchases', () => {
  assert.equal(billSituation({ ...invoice, bill }, today).total, 128437);
  assert.equal(billSituation(invoice, today).total, 100000);
  assert.equal(billSituation({ ...invoice, bill, paid: 28437 }, today).left, 100000);
});

test('says when it is due, overdue, paid or still open', () => {
  const chip = (fields) => billSituation({ ...invoice, bill, ...fields }, today).chip.text;
  assert.equal(chip({}), 'Vence amanhã');
  assert.equal(chip({ bill: { ...bill, dueDate: '2026-12-29' } }), 'Vence hoje');
  assert.equal(chip({ bill: { ...bill, dueDate: '2026-12-28' } }), 'Venceu há 1 dia');
  assert.equal(chip({ bill: { ...bill, dueDate: '2026-12-26' } }), 'Venceu há 3 dias');
  assert.equal(chip({ paid: 128437 }), 'Paga');
  assert.equal(chip({ bill: null, closingDate: '2027-01-23', dueDate: '2027-01-30' }), 'Fatura aberta');
});

test('what the bank reports as paid counts, without adding it to what the app linked', () => {
  const situation = (paid, linked) => billSituation({ ...invoice, total: 128437, paid: linked, bill: { ...bill, dueDate: '2026-12-09', paid } }, today);
  // The bank says it is paid and the app linked nothing.
  assert.equal(situation(128437, 0).chip.text, 'Paga');
  assert.equal(situation(128437, 0).left, 0);
  // Partial, seen by both: the greater of the two, not the sum.
  assert.equal(situation(50000, 50000).paidAmount, 50000);
  assert.equal(situation(50000, 20000).left, 78437);
  assert.equal(situation(20000, 50000).left, 78437);
  // The bank did not say.
  assert.equal(situation(null, 0).chip.text, 'Venceu há 20 dias');
  assert.equal(situation(null, 128437).chip.text, 'Paga');
});

test('without the bank number and without a linked payment, says it does not know', () => {
  const old = { ...invoice, closingDate: '2026-12-02', dueDate: '2026-12-09' };
  assert.equal(billSituation(old, today).unsure, true);
  assert.equal(billSituation(old, today).chip.text, 'Sem confirmação');
  assert.equal(billSituation({ ...old, paid: 100 }, today).chip.text, 'Venceu há 20 dias');
  assert.equal(billSituation({ ...old, bill: { ...bill, dueDate: '2026-12-09' } }, today).chip.text, 'Venceu há 20 dias');
});

test('only says a bank sends no bill after it was read and none came', () => {
  const card = { connected: true, closingDaySource: 'estimate', billsReadAt: null };
  assert.equal(sendsNoBill(card), true);
  assert.equal(sendsNoBill({ ...card, billsReadAt: '2026-12-29T00:00:00Z' }), false);
  assert.equal(sendsNoBill({ ...card, billsReadAt: undefined }), false);
  assert.equal(sendsNoBill({ ...card, closingDaySource: null }), false);
  assert.equal(sendsNoBill({ ...card, connected: false }), false);
});

test('shows zero only when the bank says there are no charges', () => {
  assert.equal(billCosts(undefined).state, 'pending');
  assert.equal(billCosts({ ...bill, financeCharges: null }).state, 'unknown');
  assert.equal(billCosts(bill).state, 'none');
  const charged = billCosts({ ...bill, financeCharges: [{ kind: 'interest', amount: 3840 }, { kind: 'iof', amount: 211 }] });
  assert.equal(charged.state, 'charged');
  assert.equal(charged.total, 4051);
});

test('never counts a charge both on the bill and on its entry', () => {
  const cards = [{ id: 'c', accountId: 'inter' }];
  const fee = (id, amount, extra) => ({ id, date: today, description: 'Tarifa', amount, kind: 'expense', category: 'Taxas', status: 'confirmed', source: 'statement', bankFee: 'fee', ...extra });
  const bills = [{ ...bill, financeCharges: [{ kind: 'interest', amount: 3840 }] }];
  assert.deepEqual(costsByBank(bills, [
    fee('same', -3840, { cardId: 'c', billId: 'b' }),
    fee('account', -1490, { accountId: 'inter' }),
    fee('refund', 490, { accountId: 'inter' }),
  ], cards), [{ accountId: 'inter', amount: 4840 }]);
  // A bill that does not inform its charges leaves the entry as the only source.
  assert.deepEqual(costsByBank([{ ...bill, financeCharges: null }], [fee('only', -990, { cardId: 'c', billId: 'b' })], cards), [{ accountId: 'inter', amount: 990 }]);
});

test('lists the purchases of that card and invoice month', () => {
  const entry = (id, fields) => ({ id, date: '2026-12-10', description: id, amount: -100, kind: 'expense', category: 'x', status: 'confirmed', source: 'statement', cardId: 'c', ...fields });
  const found = billPurchases([
    entry('old', { date: '2026-11-25', invoiceMonth: '2026-12' }),
    entry('new'),
    entry('other card', { cardId: 'd' }),
    entry('next bill', { invoiceMonth: '2027-01' }),
    entry('payment', { kind: 'card_payment' }),
  ], 'c', '2026-12');
  assert.deepEqual(found.map((item) => item.id), ['new', 'old']);
});

test('Home does not ask to pay a bill the bank reports as paid', () => {
  const paid = { ...invoice, total: 128437, bill: { ...bill, paid: 128437 } };
  assert.deepEqual(selectInvoiceAlerts([paid], today), []);
  assert.equal(selectInvoiceAlerts([{ ...paid, bill: { ...bill, paid: null } }], today)[0].remaining, 128437);
});
