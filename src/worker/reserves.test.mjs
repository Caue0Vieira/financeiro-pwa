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
const stored = { balance_cents: 100000, reserved_parts: [50000], reserved_at: '2026-12-31T11:00:00+00:00', reserved_in_balance: false };
const now = '2026-12-31T13:00:00.000Z';
const late = { ...fresh, statusDetail: { accounts: { isUpdated: false, lastUpdatedAt: '2026-12-30T08:00:00.000Z' } } };
const kept = { in_balance: false, jump: null };

test('a silent reading keeps the last value with its date, and marks it as old', () => {
  for (const data of [undefined, { hasReservedBalance: null, reservedBalances: [] }]) {
    assert.deepEqual(reserveFields(fresh, account(data, 1000), stored, 0, now), { ...kept, stale: true });
  }
  assert.deepEqual(reserveFields(fresh, account({ hasReservedBalance: true, reservedBalances: [] }, 1000), stored, 0, now),
    { has_reserve: true, ...kept, stale: true });
  // Nothing was ever told, or nothing was set aside and nothing says otherwise: there is no old value.
  assert.deepEqual(reserveFields(fresh, account(undefined), {}, 0, now), {});
  assert.deepEqual(reserveFields(fresh, account(undefined), { ...stored, reserved_parts: [] }, 0, now), kept);
  // The accounts didn't come this time: the balance is as old as the reserve.
  assert.deepEqual(reserveFields(late, account(undefined, 1000), stored, 0, now), kept);
});

test('an empty answer only zeroes when the bank did send its accounts this time', () => {
  const none = account({ hasReservedBalance: false, reservedBalances: [] }, 1000);
  assert.deepEqual(reserveFields(late, none, stored, 0, now), { has_reserve: false, ...kept });
  assert.deepEqual(reserveFields(fresh, none, stored, 0, now),
    { has_reserve: false, ...kept, reserved: [], reserved_at: fresh.lastUpdatedAt, stale: false });
  // Values that came in a late answer are dated by when the bank read them.
  assert.equal(reserveFields(late, account({ reservedBalances: [pot(1)] }), stored, 0, now).reserved_at, '2026-12-30T08:00:00.000Z');
});

test('the balance starting to count the reserve is a jump of its total that stays unexplained', () => {
  const out = { included: false, jump: null };
  const before = { balance: 100000, total: 50000, ...out };
  const pending = { balance: 150000, total: 50000, included: false, jump: 50000 };
  const inside = { ...pending, included: true };
  const read = (was, balance, { entered = 0, total = 50000, told = true, newer = true } = {}) =>
    reservedInBalance(was, { balance, total, entered, told, newer });
  // The first sight of it only raises the question; the bank's next update answers it.
  assert.deepEqual(read(before, 150000), { included: false, jump: 50000 });
  assert.deepEqual(read(before, 160000, { entered: 10000 }), { included: false, jump: 50000 });
  assert.deepEqual(read(before, 150000, { entered: 50000 }), out, 'an entry explains the jump');
  assert.deepEqual(read(before, 150000, { entered: null }), out, 'the entries were not read');
  assert.deepEqual(read(before, 150000, { total: 80000 }), out, 'the reserve changed too');
  assert.deepEqual(read(before, 150000, { told: false }), out, 'no value in this answer');
  assert.deepEqual(read(pending, 150000), { included: true, jump: 50000 });
  assert.deepEqual(read(pending, 150000, { newer: false }), { included: false, jump: 50000 }, 'the same bank update again');
  assert.deepEqual(read(pending, 150000, { told: false }), { included: false, jump: 50000 });
  assert.deepEqual(read(pending, 150000, { entered: 50000, total: 50020 }), out, 'the late entry, with cents of yield');
  // Whatever points the other way puts it back in the total.
  assert.deepEqual(read(inside, 150000, { entered: 50000, total: 50040 }), out, 'the entry that was very late');
  assert.deepEqual(read(inside, 100000, { total: 80000 }), out, 'the opposite jump');
  assert.deepEqual(read(inside, 120000, { entered: -30000, total: 80040 }), out, 'money moved from the balance into the reserve');
  assert.deepEqual(read(inside, 150000, { total: 0 }), out, 'nothing set aside');
  assert.deepEqual(read(inside, 40000), out, 'a balance smaller than the reserve cannot hold it');
  assert.deepEqual(read(inside, 150000, { total: 60000, entered: -10000 }), { included: true, jump: 50000 }, 'saved more, inside');
  assert.deepEqual(read(inside, null), { included: true, jump: 50000 }, 'no balance says nothing');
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
  await mock.query('insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,$2,$3)', [owner, itemId, 'Banco Fictício']);
  const entries = [];
  let updates = 0;
  let state;
  const source = {
    item: async () => ({ id: itemId, status: 'UPDATED', executionStatus: 'SUCCESS', products: ['TRANSACTIONS'],
      connector: { id: 1, name: 'Banco Fictício' }, lastUpdatedAt: state.updatedAt }),
    accounts: async () => [account(state.data, state.balance)],
    bills: async () => [], transactions: async () => entries, investments: async () => [], investmentTransactions: async () => [],
    connector: async () => ({ id: 1, products: [] }),
  };
  /** Syncs and gives what the net worth takes from this bank: the balance plus what is counted apart. */
  const step = async (balance, data, { moved = [], again = false } = {}) => {
    for (const amount of moved) {
      entries.push({ id: `t${entries.length}`, date: new Date().toISOString(), description: `Movimento ${entries.length}`, amount, status: 'POSTED' });
    }
    if (!again) updates++;
    state = { balance, data, updatedAt: `2026-12-31T10:${String(updates).padStart(2, '0')}:00.000Z` };
    await syncItem(db, source, owner, itemId);
    assert.deepEqual(mock.failures, []);
    const [row] = await mock.query(`select (select sum(balance_cents)::int from public.pluggy_accounts) as balance,
      (select sum(counted_cents)::int from public.bank_reserves) as counted`);
    return (row.balance + (row.counted ?? 0)) / 100;
  };
  return { step, close: () => mock.db.close() };
}

const held = (...values) => ({ hasReservedBalance: true, reservedBalances: values.map((value) => pot(value)) });
const none = { hasReservedBalance: false, reservedBalances: [] };

/** [what happened, balance, reserve, options, what the net worth must show] */
const stories = {
  'B1: an entry that is one update late, the reserve unchanged': [
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, held(500), { moved: [500] }, 2000],
  ],
  'B2: an entry that is late while the reserve yields cents, then more is saved': [
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, held(500.2), { moved: [500] }, 2000.2],
    [1500, held(500.4), {}, 2000.4], [1200, held(800.4), { moved: [-300] }, 2000.4],
  ],
  'B3: everything taken out before the bank says so, then saved again': [
    // The second answer of the bank still lists the reserve it already gave back: counted until it says otherwise.
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, none, { moved: [500] }, 1500],
    [1100, held(400), { moved: [-400] }, 1500], [1100, held(400.1), {}, 1500.1],
  ],
  'an entry two updates late leaves the reserve out only until it comes': [
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, held(500.2), {}, 1500], [1500, held(500.4), { moved: [500] }, 2000.4],
  ],
  'a wrong mark ends when money is saved again': [
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, held(500), {}, 1500], [1200, held(800), { moved: [-300] }, 2000],
  ],
  'a bank that starts counting the reserve in the balance does not have it counted twice': [
    [1000, held(500), {}, 1500], [1500, held(500), {}, 2000], [1500, held(500), { again: true }, 2000], [1500, held(500), {}, 1500],
    [1500, held(500.3), {}, 1500], [1500, held(600), { moved: [-100] }, 1500],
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
    // The balance jumps by exactly the reserve with no entry, and stays so on the next update: the bank now counts it.
    assert.equal((await sync('14', held, { balance: 1750 })).inside, false);
    assert.equal((await sync('14', held, { balance: 1750 })).inside, false, 'the same update again');
    assert.equal((await sync('15', held, { balance: 1750 })).inside, true);
    const detail = { accounts: { isUpdated: false, lastUpdatedAt: at('15') } };
    assert.equal((await sync('15', { hasReservedBalance: false, reservedBalances: [] }, { balance: 1750, detail })).parts, '{50000,25000}');
    assert.equal((await mock.query('select reserved_stale as stale from public.pluggy_accounts'))[0].stale, false);
    assert.equal((await sync('15', undefined, { balance: 1750 })).parts, '{50000,25000}');
    assert.equal((await mock.query('select reserved_stale as stale from public.pluggy_accounts'))[0].stale, true);
    const emptied = await sync('16', { hasReservedBalance: false, reservedBalances: [] }, { balance: 1750 });
    assert.deepEqual([emptied.parts, emptied.reserved_at, emptied.has], ['{}', at('16'), false]);
    assert.equal((await mock.query('select reserved_stale as stale from public.pluggy_accounts'))[0].stale, false, 'told again');
    assert.equal(state.reads, 10, 'one reading of the accounts per sync');
  } finally {
    await mock.db.close();
  }
});
