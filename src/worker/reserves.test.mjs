// Dinheiro guardado que o banco manda junto das contas: o que é lido, o que fica quando o banco não responde
// direito e se o saldo já o conta. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';

const { reserveReading, reserveFields, reservedInBalance } = await import('./reserves.ts');
const { syncItem } = await import('./sync.ts');

/** One reservation, with one amount per remuneration band. */
const pot = (...amounts) => ({
  name: 'Reserva fictícia', identification: 'r', availableAmounts: amounts.map((amount) => ({ amount, currencyCode: 'BRL' })),
});
const account = (bankData, balance = 100) => ({ id: 'conta', type: 'BANK', name: 'Conta', balance, owner: 'PESSOA FICTICIA', bankData });

test('each reservation is read with its remuneration bands added up, and empty ones are left out', () => {
  assert.deepEqual(reserveReading(account({ hasReservedBalance: true, reservedBalances: [pot(300, 200.5), pot(250), pot(0)] })),
    { has: true, parts: [50050, 25000] });
});

test('nothing is made up when the bank does not tell the value', () => {
  assert.deepEqual(reserveReading(account({ hasReservedBalance: true, reservedBalances: [] })), { has: true });
  assert.deepEqual(reserveReading(account({ hasReservedBalance: true, reservedBalances: null })), { has: true });
  // One reservation without a value, or in another currency: a partial sum would pass for the whole.
  assert.deepEqual(reserveReading(account({ hasReservedBalance: true, reservedBalances: [pot(10), { name: 'x' }] })), { has: true });
  assert.deepEqual(reserveReading(account({ reservedBalances: [{ availableAmounts: [{ amount: 10, currencyCode: 'USD' }] }] })), { has: true });
  assert.deepEqual(reserveReading(account({ hasReservedBalance: null, reservedBalances: [] })), {});
  assert.deepEqual(reserveReading(account(null)), {});
  assert.deepEqual(reserveReading(account(undefined)), {});
  assert.deepEqual(reserveReading({ type: 'CREDIT', bankData: { hasReservedBalance: true, reservedBalances: [pot(10)] } }), {});
  // Only a clear "no" empties what was known.
  assert.deepEqual(reserveReading(account({ hasReservedBalance: false, reservedBalances: null })), { has: false, parts: [] });
});

const fresh = { lastUpdatedAt: '2026-12-31T12:00:00.000Z' };
const stored = { balance_cents: 10000, reserved_parts: [50000], reserved_in_balance: false };
const now = '2026-12-31T13:00:00.000Z';

test('a silent reading writes no value, so the last one stays with its date', () => {
  assert.deepEqual(reserveFields(fresh, account(undefined), stored, 0, now), {});
  assert.deepEqual(reserveFields(fresh, account({ hasReservedBalance: true, reservedBalances: [] }), stored, 0, now),
    { has_reserve: true, in_balance: false });
});

test('an empty answer only zeroes when the bank did send its accounts this time', () => {
  const none = account({ hasReservedBalance: false, reservedBalances: [] });
  const late = { ...fresh, statusDetail: { accounts: { isUpdated: false, lastUpdatedAt: '2026-12-30T08:00:00.000Z' } } };
  assert.deepEqual(reserveFields(late, none, stored, 0, now), { has_reserve: false, in_balance: false });
  assert.deepEqual(reserveFields(fresh, none, stored, 0, now),
    { has_reserve: false, in_balance: false, reserved: [], reserved_at: fresh.lastUpdatedAt });
  // Values that came in a late answer are dated by when the bank read them.
  assert.equal(reserveFields(late, account({ reservedBalances: [pot(1)] }), stored, 0, now).reserved_at, '2026-12-30T08:00:00.000Z');
});

test('the balance starting to count the reserve shows as a jump of its total that no entry explains', () => {
  const before = { balance: 100000, total: 50000, included: false };
  const read = (balance, entered = 0, total = 50000, was = before) => reservedInBalance(was, { balance, total, entered });
  assert.equal(read(150000), true);
  assert.equal(read(160000, 10000), true);
  assert.equal(read(150000, 50000), false, 'an entry explains the jump');
  assert.equal(read(150000, null), false, 'the entries were not read');
  assert.equal(read(150000, 0, 80000), false, 'the reserve changed too');
  assert.equal(read(120000), false);
  assert.equal(read(40000, 0, 50000, { ...before, included: true }), false, 'a balance smaller than the reserve cannot hold it');
  assert.equal(read(100000, 0, 50000, { balance: 150000, total: 50000, included: true }), false, 'the opposite jump');
  assert.equal(read(150000, 0, 50000, { balance: 150000, total: 50000, included: true }), true);
  assert.equal(read(null, 0, 50000, { ...before, included: true }), true, 'no balance says nothing');
});

const itemId = '11111111-1111-4111-8111-111111111111';

test('the sync keeps the reserve from the accounts it already reads, through failed and silent readings', async () => {
  const mock = await mockSupabase();
  const db = createClient('http://supabase.ficticio', 'service-ficticia', {
    auth: { persistSession: false }, db: { retry: false },
    global: { fetch: async (input, init) => {
      const request = new Request(input, init);
      return mock.fetch(new URL(request.url), request.method, request.headers, await request.text());
    } },
  });
  const state = { reads: 0, fail: false };
  const bank = {
    item: async () => ({ id: itemId, status: 'UPDATED', executionStatus: 'SUCCESS', products: ['TRANSACTIONS'],
      connector: { id: 1, name: 'Banco Fictício' }, lastUpdatedAt: state.updatedAt, statusDetail: state.detail }),
    accounts: async () => {
      state.reads++;
      if (state.fail) throw new Error('fora do ar');
      return [account(state.data, state.balance)];
    },
    bills: async () => [], transactions: async () => [], investments: async () => [], investmentTransactions: async () => [],
    connector: async () => ({ id: 1, products: [] }),
  };
  await mock.query('insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,$2,$3)', [owner, itemId, 'Banco Fictício']);
  const at = (hour) => `2026-12-31T${hour}:00:00.000Z`;
  const stored = async () => {
    const [row] = await mock.query(`select reserved_parts::text as parts, reserved_at, has_reserve as has, reserved_in_balance as inside
      from public.pluggy_accounts`);
    return { ...row, reserved_at: row.reserved_at && new Date(row.reserved_at).toISOString() };
  };
  const sync = async (hour, data, { balance = 1000, detail } = {}) => {
    Object.assign(state, { updatedAt: at(hour), data, balance, detail });
    await syncItem(db, bank, owner, itemId);
    assert.deepEqual(mock.failures, []);
    return stored();
  };
  try {
    const held = { hasReservedBalance: true, reservedBalances: [pot(300, 200), pot(250)] };
    const first = { parts: '{50000,25000}', reserved_at: at('10'), has: true, inside: false };
    assert.deepEqual(await sync('10', held), first);
    assert.deepEqual(await sync('11', undefined), first, 'no bank data');
    assert.deepEqual(await sync('12', { hasReservedBalance: true, reservedBalances: null }), first, 'no values');
    state.fail = true;
    await assert.rejects(() => sync('13', held));
    state.fail = false;
    assert.deepEqual(await stored(), first, 'failed reading');
    // The balance jumps by exactly the reserve with no entry: the bank now counts it.
    assert.equal((await sync('14', held, { balance: 1750 })).inside, true);
    const detail = { accounts: { isUpdated: false, lastUpdatedAt: at('14') } };
    assert.equal((await sync('15', { hasReservedBalance: false, reservedBalances: [] }, { balance: 1750, detail })).parts, '{50000,25000}');
    const emptied = await sync('16', { hasReservedBalance: false, reservedBalances: [] }, { balance: 1750 });
    assert.deepEqual([emptied.parts, emptied.reserved_at, emptied.has], ['{}', at('16'), false]);
    assert.equal(state.reads, 7, 'one reading of the accounts per sync');
  } finally {
    await mock.db.close();
  }
});
