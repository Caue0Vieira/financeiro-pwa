import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectedInstallments } from './installments.ts';

const today = '2027-01-10';
const parcel = (id, number, month, extra) => ({ id, date: `${month}-03`, description: `LOJA ${number}/10`, amount: -10000, kind: 'expense',
  category: 'Compras', status: 'confirmed', source: 'pluggy', cardId: 'nu', installmentNumber: number, installmentCount: 10, invoiceMonth: month, ...extra });
const seen = (known, month) => projectedInstallments(known, month, today).map((e) => [e.installmentNumber, e.amount, e.date, e.invoiceMonth, e.projected, e.status]);

test('only the current installment arrived: the ones ahead are worked out up to the last', () => {
  const known = [parcel('a2', 2, '2026-12'), parcel('a3', 3, '2027-01', { amount: -10001 })];
  assert.deepEqual(seen(known, '2027-02'), [[4, -10001, '2027-02-03', '2027-02', true, 'planned']]);
  assert.deepEqual(seen(known, '2027-08'), [[10, -10001, '2027-08-03', '2027-08', true, 'planned']]);
  assert.deepEqual(seen(known, '2027-09'), [], 'the purchase ended');
  assert.deepEqual(seen(known, '2027-01'), [], 'the real one is already there');
  assert.deepEqual(seen(known, '2026-12'), [], 'nothing is made up for the past');
});

test('the real installment takes the place of the worked-out one, never counted twice', () => {
  // All the rest announced by the bank: nothing to work out.
  const announced = Array.from({ length: 8 }, (_, i) => parcel(`r${i}`, i + 3, i ? `2027-${String(i + 1).padStart(2, '0')}` : '2027-01'));
  assert.deepEqual(seen(announced, '2027-03'), []);
  // The 4th arrives a month late (the closing day moved): still the same purchase.
  assert.deepEqual(seen([parcel('a3', 3, '2027-01'), parcel('a4', 4, '2027-03')], '2027-04'), [[5, -10000, '2027-04-03', '2027-04', true, 'planned']]);
});

test('two equal purchases stay two, another amount is another purchase, and one the bank dropped ends', () => {
  assert.equal(seen([parcel('a', 3, '2027-01'), parcel('b', 3, '2027-01')], '2027-02').length, 2);
  assert.equal(seen([parcel('a', 2, '2026-12'), parcel('b', 3, '2027-01', { amount: -25000 })], '2027-02').length, 2);
  assert.deepEqual(seen([parcel('a', 3, '2026-11')], '2027-02'), []);
  assert.deepEqual(seen([parcel('a', 3, '2027-01', { cardId: undefined })], '2027-02'), []);
});

test('installments paid ahead share the current invoice: one purchase, nothing counted twice', () => {
  const ahead = [parcel('z1', 1, '2026-12'), parcel('c', 2, '2027-01'), parcel('b', 3, '2027-01'), parcel('a', 4, '2027-01')];
  assert.deepEqual(seen(ahead, '2027-02').map(([number]) => number), [5]);
});

test('an installment charged a little differently is still the same purchase', () => {
  const known = [parcel('b', 2, '2026-12'), parcel('c', 3, '2027-01', { amount: -10010 })];
  assert.deepEqual(seen(known, '2027-02').map(([number, amount]) => [number, amount]), [[4, -10010]]);
});

test('installments paid ahead are not worked out again, also with a discount or only the last ones', () => {
  const first = [parcel('a1', 1, '2026-12'), parcel('a2', 2, '2027-01')];
  const last = [parcel('i', 9, '2027-01'), parcel('j', 10, '2027-01', { amount: -9500 })];
  const numbers = (known, months) => months.map((month) => seen(known, month).map(([number]) => number));
  assert.deepEqual(numbers([...first, ...last], ['2027-02', '2027-07', '2027-08', '2027-09']), [[3], [8], [], []]);
  const all = Array.from({ length: 9 }, (_, i) => parcel(`p${i}`, i + 2, '2027-01', { amount: -9500 }));
  assert.deepEqual(numbers([parcel('a1', 1, '2026-12'), ...all], ['2027-02', '2027-09']), [[], []]);
  assert.deepEqual(numbers([...first, parcel('g', 7, '2027-01'), parcel('h', 8, '2027-01')], ['2027-02', '2027-07', '2027-08']), [[3], [], [9]]);
  // Outra compra igual, feita um mês depois, continua sendo outra.
  assert.deepEqual(numbers([...first, parcel('b1', 1, '2027-01')], ['2027-02']).map((n) => n.sort()), [[2, 3]]);
});

test('the worked-out installment is named with its own number', () => {
  const [next] = projectedInstallments([parcel('a2', 2, '2027-01', { description: 'LOJA PARC 02/10' })], '2027-02', today);
  assert.equal(next.description, 'LOJA PARC 03/10');
  assert.equal(projectedInstallments([parcel('a2', 2, '2027-01', { description: 'LOJA 2 de 10' })], '2027-03', today)[0].description, 'LOJA 4 de 10');
});
