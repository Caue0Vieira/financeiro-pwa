// Totais da carteira com posição zerada ou sem informação do banco. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appliedTotal, staleTotal } from './totals.ts';

const manual = { source: 'manual', value: 2000000, contributed: 1800000, updatedOn: '2026-11-01' };
const zeroed = { source: 'pluggy', value: 0, contributed: 100000, updatedOn: '2026-12-29', position: { basis: 'bank' } };
const silent = (updatedOn, value) => ({ source: 'pluggy', value, contributed: 90000, updatedOn, bankSilentSince: '2026-12-29', position: { basis: 'bank' } });

test('6: posição zerada não soma no aplicado e posição sem informação tira a comparação', () => {
  assert.equal(appliedTotal([manual, zeroed]), 1800000);
  assert.equal(appliedTotal([manual, silent('2026-12-20', 100000)]), null);
  assert.equal(staleTotal([manual, zeroed]), null);
  assert.deepEqual(staleTotal([manual, silent('2026-12-27', 100000), silent('2026-12-20', 50000)]), { value: 150000, since: '2026-12-20' });
});
