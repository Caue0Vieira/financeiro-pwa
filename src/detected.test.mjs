// Detected bills and reference budget, all with made-up data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { typicalSpending, monthBudget } from './budget.ts';
import { shiftMonth, dateInMonth } from './date.ts';
import { detectedInMonth, detectSeries, sameBill } from './detected.ts';
import { detectSubscriptions } from './subscriptions.ts';

const today = '2026-12-20';
let next = 0;
/** A bank entry; negative amounts (cents) are money out. */
const entry = (date, description, amount, over = {}) => ({
  date, description, amount, kind: amount < 0 ? 'expense' : 'income', category: 'Sem categoria', source: 'pluggy',
  accountId: 'conta', ...over, id: `e${next++}`,
});
/** One entry a month, the last `values.length` months up to `last`. */
const monthly = (description, values, day, over = {}, last = '2026-12') => values.map((amount, index) =>
  entry(dateInMonth(shiftMonth(last, index + 1 - values.length), day), description, amount, over));

const run = (history, { month = '2026-12', now = today, decisions = new Map(), rules = [], monthEntries } = {}) => detectedInMonth({
  series: detectSeries(history, decisions, now, rules), decisions, rules, month, today: now,
  monthEntries: monthEntries ?? history.filter((item) => item.date.startsWith(month)),
});
const names = (result) => result.recurrences.map((rule) => rule.description).sort();
const alive = [entry('2026-12-19', 'Padaria Exemplo', -900, { category: 'Alimentação' })];

test('rent, power, internet, a gym and a salary are found without anything typed', () => {
  const history = [
    ...alive,
    ...monthly('PIX ENVIADO IMOBILIARIA EXEMPLO', [-180000, -180000, -180000, -180000], 5, { category: 'Transferências' }, '2026-11'),
    ...monthly('PAGAMENTO DE BOLETO ENEL', [-14210, -17890, -13540, -16720], 22, { category: 'Moradia' }, '2026-11'),
    ...monthly('CLARO INTERNET', [-9990, -9990, -9990], 27, { category: 'Moradia' }, '2026-11'),
    ...monthly('PAGAMENTO DE SALARIO EMPRESA EXEMPLO', [520000, 520000, 520000, 520000], 5, { category: 'Salário' }),
  ];
  const result = run(history);
  assert.deepEqual(names(result), ['Claro Internet', 'Enel', 'Imobiliaria Exemplo', 'Salario Empresa Exemplo']);
  const by = Object.fromEntries(result.recurrences.map((rule) => [rule.description, rule]));
  assert.equal(by.Enel.detected.variable, true);
  assert.equal(by.Enel.amount, -16720);
  assert.equal(by['Imobiliaria Exemplo'].category, 'Moradia');
  assert.equal(by['Salario Empresa Exemplo'].kind, 'income');
  // The salary of this month is in; the others are still to come, each once.
  assert.deepEqual(result.planned.map((item) => [item.description, item.date]).sort(), [
    ['Claro Internet', '2026-12-27'], ['Enel', '2026-12-22'], ['Imobiliaria Exemplo', '2026-12-05'],
  ]);
  assert.ok(result.recurrences.every((rule) => !rule.autoRecord), 'the bank brings the amount: nothing is recorded by itself');
});

test('the expected one disappears when the real entry arrives', () => {
  const history = [...alive, ...monthly('CONDOMINIO EDIFICIO EXEMPLO', [-45000, -45000, -45000, -45000], 10, {}, '2026-12')];
  const result = run(history);
  assert.equal(result.recurrences.length, 1);
  assert.equal(result.planned.length, 0);
  assert.equal(result.recurrences[0].amount, -45000);
});

test('false positives stay out', () => {
  const history = [
    ...alive,
    // Stores bought from often, even at close values.
    ...[3, 10, 17, 24].flatMap((day) => monthly('Restaurante da Esquina', [-4000, -4100, -3900, -4000], day, { category: 'Alimentação' }, '2026-11')),
    // Once a month at the market, a different value each time.
    ...monthly('Supermercado Exemplo', [-41000, -52000, -38000, -47000], 6, { category: 'Mercado' }),
    // Once a month at a shop, on the same day, different values.
    ...monthly('Loja Exemplo', [-12000, -20000, -31000, -16000], 8, { category: 'Compras' }),
    // Two visits a month apart at close values are not a subscription either.
    ...monthly('Posto Avenida', [-18000, -16500], 8, { category: 'Transporte' }),
    // Installments.
    ...monthly('Loja de Moveis', [-30000, -30000, -30000, -30000], 9, { installmentCount: 10 }),
    // Card bill, own transfer (marked by the bank) and investments.
    ...monthly('Pagamento de fatura', [-230000, -230000, -230000, -230000], 10, { kind: 'card_payment' }),
    ...monthly('PIX ENVIADO MINHA CONTA', [-50000, -50000, -50000, -50000], 11, { kind: 'transfer' }),
    ...monthly('Aplicacao RDB', [-50000, -50000, -50000, -50000], 12, { kind: 'investment', category: 'Investimentos' }),
    ...monthly('RESGATE CDB', [50000, 50000, 50000, 50000], 13),
    // Own transfer the bank did not mark: left one account, arrived in the other.
    ...monthly('PIX ENVIADO FULANO', [-80000, -80000, -80000, -80000], 14, { category: 'Transferências' }),
    ...monthly('PIX RECEBIDO FULANO', [80000, 80000, 80000, 80000], 14, { accountId: 'outra', category: 'Transferências' }),
    // Occasional Pix to a person: irregular days and values.
    entry('2026-08-03', 'PIX ENVIADO MARIA', -5000, { category: 'Transferências' }),
    entry('2026-09-19', 'PIX ENVIADO MARIA', -12000, { category: 'Transferências' }),
    entry('2026-11-27', 'PIX ENVIADO MARIA', -3000, { category: 'Transferências' }),
    entry('2026-12-11', 'PIX ENVIADO MARIA', -8000, { category: 'Transferências' }),
    // Same value, but only three times: not enough for a person.
    ...monthly('PIX ENVIADO JOSE', [-15000, -15000, -15000], 16, { category: 'Transferências' }),
    // Nobody is named.
    ...monthly('PIX ENVIADO', [-7000, -7000, -7000, -7000], 17, { category: 'Transferências' }),
  ];
  assert.deepEqual(names(run(history)), []);
});

test('a bill with few entries is left out', () => {
  assert.deepEqual(names(run([...alive, ...monthly('CONDOMINIO EXEMPLO', [-45000, -45000], 10)])), []);
});

test('a variable value needs a clear pattern and a household bill', () => {
  const variable = [-14000, -18000, -12500, -16500];
  assert.deepEqual(names(run([...alive, ...monthly('COPASA', variable, 8)])), ['Copasa']);
  // The same values at a place that says nothing about being a bill.
  assert.deepEqual(names(run([...alive, ...monthly('Oficina Exemplo', variable, 8)])), []);
  // Three times is not yet clear for a variable one.
  assert.deepEqual(names(run([...alive, ...monthly('COPASA', variable.slice(1), 8)])), []);
  // Values too far apart.
  assert.deepEqual(names(run([...alive, ...monthly('COPASA', [-4000, -30000, -9000, -61000], 8)])), []);
});

test('a late month is still one bill, paid once, and the next stays expected', () => {
  const history = [
    ...alive,
    entry('2026-08-10', 'CONDOMINIO EXEMPLO', -45000), entry('2026-09-10', 'CONDOMINIO EXEMPLO', -45000),
    // October's paid in November, two days before November's.
    entry('2026-11-08', 'CONDOMINIO EXEMPLO', -45900), entry('2026-11-10', 'CONDOMINIO EXEMPLO', -45000),
  ];
  const result = run(history);
  assert.deepEqual(names(result), ['Condominio Exemplo']);
  assert.deepEqual(result.planned.map((item) => item.date), ['2026-12-10']);
  assert.equal(run(history, { month: '2026-10' }).planned.length, 0, 'nothing is invented in a past month');
});

test('a bill that stopped leaves; a silent bank stops nothing', () => {
  const history = monthly('CONDOMINIO EXEMPLO', [-45000, -45000, -45000, -45000], 10, {}, '2026-10');
  assert.deepEqual(names(run([...history, ...alive])), []);
  assert.deepEqual(names(run(history)), ['Condominio Exemplo']);
  // Unless it is far too long ago.
  assert.deepEqual(names(run(history, { now: '2027-03-20', month: '2027-03' })), []);
});

test('a typed bill and the detected one are counted once', () => {
  const history = [
    ...alive,
    ...monthly('PIX ENVIADO IMOBILIARIA EXEMPLO', [-180000, -180000, -180000, -180000], 5, { category: 'Transferências' }, '2026-11'),
    ...monthly('ENEL', [-14210, -17890, -13540, -16720], 22, { category: 'Moradia' }, '2026-11'),
    ...monthly('SPOTIFY', [-2190, -2190, -2190], 12, { category: 'Assinaturas' }, '2026-11'),
  ];
  const rule = (description, amount, day, category = 'Moradia') => ({ id: description, description, amount, kind: 'expense', category, startMonth: '2026-01', day });
  const rules = [rule('Aluguel', -180000, 5), rule('Conta de luz', -15000, 20), rule('Spotify', -2190, 12, 'Assinaturas')];
  const result = run(history, { rules });
  assert.deepEqual(result.recurrences, []);
  assert.deepEqual(result.planned, []);
  // Entries the server already linked to a typed bill never make a second one.
  const linked = history.map((item) => item.description === 'ENEL' ? { ...item, recurrenceId: 'Conta de luz' } : item);
  assert.ok(!names(run(linked, { rules: [rules[1]] })).includes('Enel'));
  // Ending the typed one does not bring the same charges back as a detected one.
  assert.ok(!names(run(linked, { rules: [{ ...rules[1], endMonth: '2026-11' }] })).includes('Enel'));
});

test('a planned entry typed by hand covers the expected one', () => {
  const history = [...alive, ...monthly('ENEL', [-14210, -17890, -13540, -16720], 22, { category: 'Moradia' }, '2026-11')];
  const typed = entry('2026-12-23', 'Energia elétrica', -16000, { source: 'manual', category: 'Moradia' });
  assert.equal(run(history).planned.length, 1);
  assert.equal(run(history, { monthEntries: [typed] }).planned.length, 0);
});

test('same amount and day is the same bill; a different one is not', () => {
  const typed = { description: 'Parcela do carro', amount: -90000, kind: 'expense', category: 'Transporte', day: 15 };
  assert.equal(sameBill(typed, { name: 'Banco Exemplo Financiamento', kind: 'expense', amount: 90500, day: 16, category: 'Sem categoria' }), true);
  assert.equal(sameBill(typed, { name: 'Condominio', kind: 'expense', amount: 45000, day: 15, category: 'Moradia' }), false);
  assert.equal(sameBill(typed, { name: 'Empresa', kind: 'income', amount: 90000, day: 15, category: 'Salário' }), false);
});

test('salary paid in two parts is two incomes under one dismissal', () => {
  const history = [
    ...alive,
    ...monthly('TED EMPRESA EXEMPLO', [208000, 208000, 208000, 208000], 20, { category: 'Salário' }, '2026-11'),
    ...monthly('TED EMPRESA EXEMPLO', [312000, 312000, 312000, 312000], 5, { category: 'Salário' }),
    entry('2026-12-18', 'TED EMPRESA EXEMPLO', 520000, { category: 'Salário' }),
  ];
  const result = run(history);
  assert.deepEqual(result.recurrences.map((rule) => [rule.day, rule.amount]).sort(), [[20, 208000], [5, 312000]]);
  assert.equal(new Set(result.recurrences.map((rule) => rule.detected.key)).size, 1);
  // The December bonus is not next month's pay.
  assert.equal(run(history, { month: '2027-01' }).planned.length, 2);
  const dismissed = run(history, { decisions: new Map([[result.recurrences[0].detected.key, 'ignored']]) });
  assert.deepEqual([dismissed.recurrences.length, dismissed.planned.length, dismissed.dismissed.length], [0, 0, 1]);
});

test('subscriptions count without being confirmed, once, and leave when dismissed', () => {
  const history = [...alive, ...monthly('NETFLIX.COM', [-4490, -4490, -4490], 25, { cardId: 'cartao', accountId: undefined }, '2026-11')];
  const result = run(history);
  assert.deepEqual(result.recurrences.map((rule) => [rule.category, rule.amount, rule.cardId]), [['Assinaturas', -4490, 'cartao']]);
  assert.deepEqual(result.planned.map((item) => [item.date, item.amount]), [['2026-12-25', -4490]]);
  const dismissed = run(history, { decisions: new Map([['netflix', 'ignored']]) });
  assert.deepEqual([dismissed.recurrences, dismissed.planned], [[], []], 'not offered again as a fixed bill either');
});

test('a yearly subscription only counts in the month it renews', () => {
  const history = [...alive, entry('2025-12-28', 'Registro de dominio', -6990), entry('2024-12-28', 'Registro de dominio', -6990)];
  history.push(entry('2025-12-28', 'Antivirus Exemplo', -9000), entry('2026-12-02', 'Antivirus Exemplo', -9000));
  assert.deepEqual(names(run(history, { month: '2027-02', now: today })), []);
});

test('rent, power or a monthly Pix are not listed as subscriptions, unless the user said so', () => {
  const charges = [['2026-09-05', 180000], ['2026-10-05', 180000], ['2026-11-05', 180000]];
  const groups = ['Aluguel apto', 'PIX ENVIADO MARIA', 'ENEL'].map((description) => ({ description, charges }));
  assert.deepEqual(detectSubscriptions(groups, new Map(), '2026-11-21'), []);
  assert.deepEqual(detectSubscriptions(groups, new Map([['aluguel apto', 'confirmed']]), '2026-11-21').map((item) => item.key), ['aluguel apto']);
});

// Reference budget: median of the last complete months.
const spending = (totals, last = '2026-11') => totals.map((total, index) =>
  entry(dateInMonth(shiftMonth(last, index + 1 - totals.length), 2), 'Gasto', -total));

test('the reference budget is the median of complete months, unmoved by an odd one', () => {
  const history = spending([310000, 295000, 320000, 905000, 301000, 298000]);
  // Sorted: 2950, 2980, 3010, 3100, 3200, 9050 -> (3010 + 3100) / 2 = 3055 -> R$ 3.060.
  assert.deepEqual(typicalSpending(history, '2026-12', today), { amount: 306000, months: 6 });
  // The current month, still open, never counts.
  assert.deepEqual(typicalSpending([...history, entry('2026-12-03', 'Gasto', -5000000)], '2026-12', today), { amount: 306000, months: 6 });
  // Refunds are taken off.
  assert.equal(typicalSpending([...spending([100000, 100000, 100000]), entry('2026-11-20', 'Estorno', 30000, { kind: 'refund' })], '2026-12', today).amount, 100000);
});

test('without three complete months there is no number', () => {
  assert.equal(typicalSpending(spending([300000, 300000]), '2026-12', today), null);
  // The history starts in the middle of a month: that one is not complete.
  const partial = [entry('2026-09-17', 'Gasto', -100000), ...spending([300000, 300000])];
  assert.equal(typicalSpending(partial, '2026-12', today), null);
  // A month with nothing is a hole in the data, not a cheap month.
  const hole = [entry('2026-08-01', 'Gasto', -300000), entry('2026-09-10', 'Gasto', -300000), entry('2026-11-10', 'Gasto', -300000)];
  assert.deepEqual(typicalSpending(hole, '2026-12', today), { amount: 300000, months: 3 });
  assert.deepEqual(monthBudget({ month: '2026-12', own: 0, history: spending([300000]), today }), { budget: 0 });
});

test('the month\'s own value wins, then the last one set, then the reference', () => {
  const history = spending([300000, 300000, 300000]);
  assert.deepEqual(monthBudget({ month: '2026-12', own: 250000, history, today }), { budget: 250000 });
  assert.deepEqual(monthBudget({ month: '2026-12', own: 0, lastSet: { month: '2026-08-01', amount: 270000 }, history, today }),
    { budget: 270000, budgetSource: { kind: 'carried', month: '2026-08' } });
  assert.deepEqual(monthBudget({ month: '2026-12', own: 0, history, today }),
    { budget: 300000, budgetSource: { kind: 'estimate', months: 3 } });
});
