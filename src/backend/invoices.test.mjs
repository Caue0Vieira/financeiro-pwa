import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDemoService } from './demo.ts';
import { buildInvoices, cardDaysOf, invoicesToPay, loadBills, loadInvoices, loadProjected, pendingCardCharges, readBills } from './invoices.ts';
import { currentMonth, shiftMonth } from '../date.ts';

/** Answers each table with fixed rows, whatever the filters, and keeps the filters used. */
function fakeDb(tables) {
  const calls = [];
  return {
    calls,
    // The server function of the newest migration is not there: the app falls back to the purchases.
    rpc: async () => ({ data: null, error: { code: 'PGRST202' } }),
    from(table) {
      const queue = tables[table];
      const result = Array.isArray(queue?.[0]) ? queue.shift() : queue;
      const query = new Proxy({}, {
        get: (_, name) => name === 'then'
          ? (resolve) => resolve(result instanceof Error ? { data: null, error: result } : { data: result ?? [], error: null })
          : (...args) => { calls.push([table, name, ...args]); return query; },
      });
      return query;
    },
  };
}

const cards = [
  { id: 'nu', closing_day: 28, due_day: 5, archived: false },
  { id: 'inter', closing_day: 3, due_day: 10, archived: false },
  { id: 'old', closing_day: 1, due_day: 8, archived: true },
];
const rule = (id, card_id, day_of_month, extra) => ({
  id, card_id, day_of_month, starts_on: '2026-01-01', ends_on: null, kind: 'expense', amount_cents: '-5000', ...extra,
});

const billRow = (id, card_id, due_on, extra) => ({ id, card_id, month: `${due_on.slice(0, 7)}-01`, due_on, closing_on: null,
  total_cents: '12345', minimum_cents: null, finance_charges: null, paid_cents: null, ...extra });

test("the bank's official bill goes on its card's month, the latest due one; unread bills are not an empty list", async () => {
  const db = fakeDb({
    cards,
    card_bills: [billRow('early', 'nu', '2027-01-05'), billRow('late', 'nu', '2027-01-20', { minimum_cents: 100, finance_charges: [{ kind: 'iof', amount: 7 }] }),
      billRow('other-month', 'inter', '2027-02-10')],
  });
  const [nu, inter] = await loadInvoices(db, '2027-01');
  assert.deepEqual(nu.bill, { id: 'late', cardId: 'nu', month: '2027-01', dueDate: '2027-01-20', closingDate: null, total: 12345,
    minimumPayment: 100, financeCharges: [{ kind: 'iof', amount: 7 }], paid: null });
  assert.equal(inter.bill, undefined);
  const refused = (code) => Object.assign(new Error('recusado'), { code });
  for (const code of ['42P01', 'PGRST205']) assert.equal(await loadBills(fakeDb({ card_bills: refused(code) })), null);
});

test('bills that fail to be read are a part that did not come, not a month without bills', async () => {
  const refused = (code) => Object.assign(new Error('recusado'), { code });
  await assert.rejects(loadBills(fakeDb({ card_bills: refused('57014') })));
  await assert.rejects(loadInvoices(fakeDb({ cards, card_bills: new Error('fetch failed') }), '2027-01'));
  assert.deepEqual(await readBills(fakeDb({ card_bills: refused('42501') })), { bills: null, failed: ['invoices', 'bills'] });
  assert.deepEqual(await readBills(fakeDb({ card_bills: refused('42P01') })), { bills: null, failed: [] });
});

test('to pay counts the greater of what the app linked and what the bank says was paid, never both', () => {
  const invoice = (paid, bill) => ({ cardId: 'c', month: '2027-01', total: 90000, paid, ...(bill && { bill }) });
  const toPay = (paid, total, bank) => invoicesToPay([invoice(paid, { total, paid: bank })]);
  // O total oficial difere do calculado (o pagamento nem foi sugerido) e o banco diz que foi pago.
  assert.equal(toPay(0, 100000, 100000), 0);
  // Paga em duas vezes, nenhuma ligada no app.
  assert.equal(toPay(0, 90000, 90000), 0);
  assert.equal(toPay(45000, 90000, 90000), 0);
  assert.equal(toPay(45000, 100000, 90000), 10000, 'o maior, não a soma');
  assert.equal(toPay(90000, 90000, null), 0);
  assert.equal(invoicesToPay([invoice(0), invoice(100000)]), 90000);
});

test('installments not sent yet stand beside the invoice, outside its total; past months read none', async () => {
  const next = shiftMonth(currentMonth(), 1);
  const row = { id: 't1', card_id: 'nu', occurred_on: `${currentMonth()}-02`, description: 'LOJA 2/5', amount_cents: '-3000', kind: 'expense',
    category: 'Compras', status: 'confirmed', installment_number: 2, installment_count: 5, invoice_month: `${currentMonth()}-01` };
  // The first read of transactions is the month's charges, then the recorded recurring ones, then the installments.
  const db = () => fakeDb({ cards, transactions: [[], [], [row]] });
  const [nu] = await loadInvoices(db(), next);
  assert.deepEqual([Math.abs(nu.total), nu.projected], [0, 3000]);
  assert.deepEqual(await loadProjected(fakeDb({ transactions: [row] }), shiftMonth(currentMonth(), -1)), []);
});

test('a month of invoices adds purchases, refunds, recurring charges still to come and payments', async () => {
  const db = fakeDb({
    cards,
    transactions: [
      [
        { card_id: 'nu', kind: 'expense', amount_cents: '-10000' },
        { card_id: 'nu', kind: 'refund', amount_cents: 2000 },
        { card_id: 'nu', kind: 'card_payment', amount_cents: 99999 },
      ],
      [
        { recurring_rule_id: 'recorded', occurred_on: '2026-12-15', status: 'confirmed' },
        { recurring_rule_id: 'review', occurred_on: '2027-01-02', status: 'review' },
      ],
    ],
    recurring_rules: [
      rule('pending', 'nu', 10), // 10 Dec closes on 28 Dec: due on 5 Jan.
      rule('recorded', 'nu', 15),
      rule('review', 'inter', 2, { amount_cents: -700 }), // 2 Jan closes on 3 Jan: due on 10 Jan.
    ],
    invoices: [{ card_id: 'nu', invoice_payments: [{ amount_cents: '1000' }, { amount_cents: 500 }] }, { card_id: 'inter', invoice_payments: [] }],
    card_invoice_dates: [{ card_id: 'inter', closing_on: null, due_on: '2027-01-12' }],
  });
  assert.deepEqual(await loadInvoices(db, '2027-01'), [
    { cardId: 'nu', month: '2027-01', closingDate: '2026-12-28', dueDate: '2027-01-05', adjusted: false, total: 13000, paid: 1500 },
    { cardId: 'inter', month: '2027-01', closingDate: '2027-01-03', dueDate: '2027-01-12', adjusted: true, total: 700, paid: 0 },
  ]);
  // The read of installments ahead only happens for the current month or later: it has its own test.
  const filters = db.calls.filter(([, name]) => ['or', 'eq', 'gte', 'lt'].includes(name)).map((call) => call.join(' '))
    .filter((call) => !/source pluggy|gte invoice_month/.test(call));
  assert.deepEqual(filters.sort(), [
    'card_invoice_dates eq month 2027-01-01',
    'invoices eq month 2027-01-01',
    'recurring_rules lt starts_on 2027-02-01',
    'recurring_rules or ends_on.is.null,ends_on.gte.2026-11-01',
    'transactions gte occurred_on 2026-11-01',
    'transactions lt occurred_on 2027-02-01',
    'transactions or invoice_month.eq.2027-01-01,and(invoice_month.is.null,occurred_on.gte.2027-01-01,occurred_on.lt.2027-02-01)',
  ]);
  assert.ok(!db.calls.some(([table]) => ['investments', 'market_rates', 'goals'].includes(table)));
});

test('a failed read rejects instead of showing a wrong invoice; only the adjusted dates are optional', async () => {
  await assert.rejects(loadInvoices(fakeDb({ cards, transactions: new Error('rede') }), '2027-01'), /rede/);
  const [invoice] = await loadInvoices(fakeDb({ cards, card_invoice_dates: new Error('relation does not exist') }), '2027-01');
  assert.equal(invoice.dueDate, '2027-01-05');
});

test('an archived card stays while it has something charged or paid', () => {
  const build = (charges, paid) => buildInvoices({ month: '2027-01', cards: [cards[2]], charges, paid: new Map(paid), overrides: [] }).length;
  assert.equal(build([], []), 0);
  assert.equal(build([{ cardId: 'old', kind: 'expense', amount: -100 }], []), 1);
  assert.equal(build([], [['old', 100]]), 1);
});

test('rules paid from the account never enter an invoice', () => {
  assert.deepEqual(pendingCardCharges([rule('rent', null, 5)], new Set(), cardDaysOf(cards), '2027-01'), []);
});

test('the demo answers the same invoices as its dashboard', async () => {
  const service = createDemoService();
  for (const month of [shiftMonth(currentMonth(), -1), currentMonth(), shiftMonth(currentMonth(), 1)]) {
    assert.deepEqual(await service.invoices(month), (await service.dashboard(month)).invoices);
  }
});
