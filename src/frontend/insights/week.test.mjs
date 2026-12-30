import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markReviewSeen, reviewDay, reviewSeen, reviewWeek, weekHistoryFrom, weekLabel, weekReview } from './week.ts';
import { attention } from './attention.ts';

const entry = (date, amount, fields = {}) => ({ date, amount, description: 'x', kind: 'expense', status: 'confirmed', ...fields });
/** One purchase of `cents` on the Monday of each of the `count` weeks before 2026-12-21. */
const history = (count, cents) => Array.from({ length: count }, (_, i) => {
  const date = new Date(Date.UTC(2026, 11, 21 - 7 * (i + 1), 12)).toISOString().slice(0, 10);
  return entry(date, -cents);
});

test('reviews the last full week, or the one ending today on a Sunday', () => {
  assert.deepEqual(reviewWeek('2026-12-29'), { start: '2026-12-21', end: '2026-12-27' });
  assert.deepEqual(reviewWeek('2026-12-27'), { start: '2026-12-21', end: '2026-12-27' });
  assert.deepEqual(reviewWeek('2026-12-26'), { start: '2026-12-14', end: '2026-12-20' });
  assert.equal(weekHistoryFrom('2026-12-27'), '2026-10-26');
  assert.deepEqual(['2026-12-27', '2026-12-29', '2026-12-30'].map(reviewDay), [true, true, false]);
});

test('counts spending by purchase date and leaves out what is not spending', () => {
  const review = weekReview([
    entry('2026-12-21', -8490),
    entry('2026-12-24', -15630),
    entry('2026-12-24', 1000, { kind: 'refund' }),
    entry('2026-12-25', -50000, { kind: 'card_payment' }),
    entry('2026-12-25', -50000, { kind: 'transfer' }),
    entry('2026-12-25', -50000, { kind: 'saving' }),
    entry('2026-12-26', -9999, { status: 'planned' }),
    entry('2026-12-28', -700),
  ], '2026-12-27');
  assert.equal(review.total, 8490 + 15630 - 1000);
  assert.deepEqual(review.days.map((day) => day.amount), [8490, 0, 0, 14630, 0, 0, 0]);
  assert.deepEqual(review.biggest.map((item) => item.amount), [-15630, -8490]);
});

test('compares with eight weeks, and not at all with less than four', () => {
  const full = weekReview([...history(8, 76000), entry('2026-12-22', -64230)], '2026-12-27');
  assert.equal(full.normal, 76000);
  assert.equal(full.difference, -11770);
  assert.equal(full.earlier.length, 8);
  assert.equal(weekReview(history(4, 100), '2026-12-27').normal, 100);
  const short = weekReview(history(3, 100), '2026-12-27');
  assert.equal(short.normal, null);
  assert.equal(short.difference, null);
});

test('names the week and remembers it was seen', () => {
  assert.equal(weekLabel('2026-12-21', '2026-12-27'), '21 a 27 de dezembro');
  assert.equal(weekLabel('2026-12-28', '2027-01-03'), '28 de dezembro a 3 de janeiro');
  const kept = new Map();
  const store = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  assert.equal(reviewSeen('2026-12-27', store), false);
  markReviewSeen('2026-12-27', store);
  assert.equal(reviewSeen('2026-12-27', store), true);
  assert.equal(reviewSeen('2027-01-03', store), false);
});

test('asks for attention in order, three at the most', () => {
  const invoices = [{ cardId: 'c', month: '2026-12', dueDate: '2026-12-30', remaining: 100 }];
  const budgets = [{ category: 'Assinaturas', amount: 200 }, { category: 'Lazer', amount: 500 }];
  const categories = [{ name: 'assinaturas', amount: 301 }, { name: 'Lazer', amount: 500 }];
  const items = attention({ question: 'q', invoices, budgets, categories });
  assert.deepEqual(items.map((item) => item.kind), ['question', 'invoice', 'limit']);
  // Exactly at the limit has not passed it.
  assert.deepEqual(attention({ invoices: [], budgets, categories }).map((item) => item.category), ['Assinaturas']);
  assert.equal(attention({ question: 'q', invoices: [...invoices, ...invoices, ...invoices], budgets, categories }).length, 3);
});
