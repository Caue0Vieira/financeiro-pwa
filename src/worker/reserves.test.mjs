// Dinheiro guardado que o banco manda junto das contas: o que é lido, o que fica quando o banco não responde
// direito. A reserva informada soma sempre ao saldo. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';

const { reserveReading, reserveFields } = await import('./reserves.ts');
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
const stored = { reserved_parts: [50000] };
const now = '2026-12-31T13:00:00.000Z';
const late = { ...fresh, statusDetail: { accounts: { isUpdated: false, lastUpdatedAt: '2026-12-30T08:00:00.000Z' } } };

test('a silent reading keeps the last value with its date, and marks it as old', () => {
  for (const data of [undefined, { hasReservedBalance: null, reservedBalances: [] }]) {
    assert.deepEqual(reserveFields(fresh, account(data, 1000), stored, now), { stale: true });
  }
  assert.deepEqual(reserveFields(fresh, account({ hasReservedBalance: true, reservedBalances: [] }, 1000), stored, now),
    { has_reserve: true, stale: true });
  // Nothing was ever told, or nothing was set aside and nothing says otherwise: there is no old value.
  assert.deepEqual(reserveFields(fresh, account(undefined), {}, now), {});
  assert.deepEqual(reserveFields(fresh, account(undefined), { reserved_parts: [] }, now), {});
  // The accounts didn't come this time: the balance is as old as the reserve.
  assert.deepEqual(reserveFields(late, account(undefined, 1000), stored, now), {});
});

test('an empty answer only zeroes when the bank did send its accounts this time', () => {
  const none = account({ hasReservedBalance: false, reservedBalances: [] }, 1000);
  assert.deepEqual(reserveFields(late, none, stored, now), { has_reserve: false });
  assert.deepEqual(reserveFields(fresh, none, stored, now),
    { has_reserve: false, reserved: [], reserved_at: fresh.lastUpdatedAt, stale: false });
  // Values that came in a late answer are dated by when the bank read them.
  assert.equal(reserveFields(late, account({ reservedBalances: [pot(1)] }), stored, now).reserved_at, '2026-12-30T08:00:00.000Z');
});

const itemId = '11111111-1111-4111-8111-111111111111';

/** A connection read by the real sync; each step is one update of the bank, with its balance, reserve and new entries. */
async function bank() {
  const mock = await mockSupabase();
  const db = createClient('http://supabase.ficticio', 'service-ficticia', {
    auth: { persistSession: false }, db: { retry: false },
    global: { fetch: async (input, init) => {
      const request = new Request(input, init);
      return mock.fetch(new URL(request.url), request.method, request.headers, await request.text());
    } },
  });
  let id;
  const connect = (next) => {
    id = next;
    return mock.query('insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,$2,$3)', [owner, id, 'Banco Fictício']);
  };
  await connect(itemId);
  const entries = [];
  let updates = 0;
  let state;
  const source = {
    item: async () => ({ id, status: 'UPDATED', executionStatus: 'SUCCESS', products: ['TRANSACTIONS'],
      connector: { id: 1, name: 'Banco Fictício' }, lastUpdatedAt: state.updatedAt }),
    accounts: async () => [account(state.data, state.balance)],
    bills: async () => [], transactions: async () => entries, investments: async () => [], investmentTransactions: async () => [],
    connector: async () => ({ id: 1, products: [] }),
  };
  /** Syncs and gives what the net worth takes from this bank: the balance plus what is counted apart. */
  const step = async (balance, data, { moved = [] } = {}) => {
    for (const amount of moved) {
      entries.push({ id: `t${entries.length}`, date: new Date().toISOString(), description: `Movimento ${entries.length}`, amount, status: 'POSTED' });
    }
    updates++;
    state = { balance, data, updatedAt: `2026-12-31T10:${String(updates).padStart(2, '0')}:00.000Z` };
    await syncItem(db, source, owner, id);
    assert.deepEqual(mock.failures, []);
    const [row] = await mock.query(`select (select sum(balance_cents)::int from public.pluggy_accounts) as balance,
      (select sum(counted_cents)::int from public.bank_reserves) as counted`);
    return (row.balance + (row.counted ?? 0)) / 100;
  };
  return { mock, step, connect, close: () => mock.db.close() };
}

const held = (...values) => ({ hasReservedBalance: true, reservedBalances: values.map((value) => pot(value)) });
const none = { hasReservedBalance: false, reservedBalances: [] };

/** [balance, reserve, new entries, what the net worth must show]: always the balance plus the reserve the bank told. */
const stories = {
  'creating a pot, with the entry one update late': [
    [2000, none, {}, 2000], [1500, held(500), {}, 2000], [1500, held(500), { moved: [-500] }, 2000],
    [1500, held(500), {}, 2000], [1500, held(500.2), {}, 2000.2], [1450, held(500.4), { moved: [-50] }, 1950.4],
  ],
  'an expense of the same size as the reserve, with the entry late': [
    [2000, held(500), {}, 2500], [1500, held(500), {}, 2000], [1500, held(500), { moved: [-500] }, 2000],
    [1500, held(500), {}, 2000], [1400, held(500.3), { moved: [-100] }, 1900.3],
  ],
  'money received, with the entry late': [
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, held(500), { moved: [500] }, 2000],
  ],
  'two late entries arriving around each other': [
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, held(500.1), {}, 2000.1],
    [1400, held(500.2), { moved: [500] }, 1900.2], [1400, held(500.3), { moved: [-100] }, 1900.3],
  ],
  'saving, taking out and emptying, with the entries together': [
    [2000, none, {}, 2000], [1500, held(500), { moved: [-500] }, 2000], [1700, held(300), { moved: [200] }, 2000],
    [2000, none, { moved: [300] }, 2000],
  ],
  'saving, taking out and emptying, with the entries late': [
    [2000, none, {}, 2000], [1500, held(500), {}, 2000], [1500, held(500), { moved: [-500] }, 2000],
    [1700, held(300), {}, 2000], [1700, held(300), { moved: [200] }, 2000],
    [2000, none, {}, 2000], [2000, none, { moved: [300] }, 2000],
  ],
};

for (const [name, steps] of Object.entries(stories)) {
  test(name, async () => {
    const connection = await bank();
    try {
      const shown = [];
      for (const [balance, data, options] of steps) shown.push(await connection.step(balance, data, options));
      assert.deepEqual(shown, steps.map((step) => step[3]));
    } finally {
      await connection.close();
    }
  });
}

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
    const [row] = await mock.query('select reserved_parts::text as parts, reserved_at, has_reserve as has from public.pluggy_accounts');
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
    const first = { parts: '{50000,25000}', reserved_at: at('10'), has: true };
    assert.deepEqual(await sync('10', held), first);
    assert.deepEqual(await sync('11', undefined), first, 'no bank data');
    assert.deepEqual(await sync('12', { hasReservedBalance: true, reservedBalances: null }), first, 'no values');
    state.fail = true;
    await assert.rejects(() => sync('13', held));
    state.fail = false;
    assert.deepEqual(await stored(), first, 'failed reading');
    await sync('14', held, { balance: 1750 });
    const detail = { accounts: { isUpdated: false, lastUpdatedAt: at('15') } };
    assert.equal((await sync('15', { hasReservedBalance: false, reservedBalances: [] }, { balance: 1750, detail })).parts, '{50000,25000}');
    assert.equal((await mock.query('select reserved_stale as stale from public.pluggy_accounts'))[0].stale, false);
    assert.equal((await sync('15', undefined, { balance: 1750 })).parts, '{50000,25000}');
    assert.equal((await mock.query('select reserved_stale as stale from public.pluggy_accounts'))[0].stale, true);
    const emptied = await sync('16', { hasReservedBalance: false, reservedBalances: [] }, { balance: 1750 });
    assert.deepEqual([emptied.parts, emptied.reserved_at, emptied.has], ['{}', at('16'), false]);
    assert.equal((await mock.query('select reserved_stale as stale from public.pluggy_accounts'))[0].stale, false, 'told again');
    assert.equal(state.reads, 8, 'one reading of the accounts per sync');
  } finally {
    await mock.db.close();
  }
});

test('a removed bank linked again goes back to the same app account and keeps the day the reserve arrived', async () => {
  const connection = await bank();
  const { mock, step, connect } = connection;
  const rows = () => mock.query(`select r.item_id as item, r.arrived_on::text as day, r.arrived_cents::int as value, r.account_id = a.account_id as same
    from public.reserve_arrivals r join public.pluggy_accounts a on a.item_id = r.item_id`);
  try {
    await step(1000, held(500));
    await mock.query("update public.reserve_arrivals set arrived_on = '2026-01-15'");
    const [{ id: before }] = await mock.query('select id from public.accounts');
    await mock.query('delete from public.pluggy_items');
    assert.equal((await mock.query('select count(*)::int as n from public.reserve_arrivals'))[0].n, 1, 'the arrival outlives the connection');
    await connect('22222222-2222-4222-8222-222222222222');
    await step(1000, held(800));
    assert.deepEqual(await mock.query('select id from public.accounts'), [{ id: before }]);
    assert.deepEqual(await rows(), [{ item: '22222222-2222-4222-8222-222222222222', day: '2026-01-15', value: 50000, same: true }]);
  } finally {
    await connection.close();
  }
});
