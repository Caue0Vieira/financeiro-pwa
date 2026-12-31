// Migration 20261231120000_guarded_money: a conferência, a volta e a aplicação de novo, como seriam rodadas no
// SQL Editor. Dados fictícios.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { mockSupabase, owner } from './mockRest.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('the guarded money migration applies, checks out, comes back and applies again', async () => {
  const mock = await mockSupabase({ until: '20261231120000' });
  const [up, down, check] = await Promise.all([
    read('./migrations/20261231120000_guarded_money.sql'), read('./manual/guarded_money_down.sql'), read('./manual/guarded_money_check.sql'),
  ]);
  const checked = async () => Object.values((await mock.db.query(check)).rows[0]);
  const before = [0, 0, 0, false, false, false];
  const after = [6, 1, 2, true, true, true];
  const item = '11111111-1111-4111-8111-111111111111';
  try {
    await mock.query("insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,$2,'Banco Fictício')", [owner, item]);
    const [{ id: account }] = await mock.query("insert into public.accounts(user_id, name) values ($1,'Conta Fictícia') returning id", [owner]);
    await mock.query("insert into public.pluggy_accounts(pluggy_account_id,user_id,item_id,account_id,balance_cents) values ('conta',$1,$2,$3,1000)",
      [owner, item, account]);
    const settle = () => mock.query('select public.settle_sync($1, $2::jsonb) as r', [owner, JSON.stringify([
      { pluggy_account_id: 'conta', balance: 2000, has_reserve: true, in_balance: false, reserved: [500], reserved_at: '2026-12-31T12:00:00Z' }])]);
    const day = async () => (await mock.query('select accounts_cents::int as accounts from public.net_worth_snapshots'))[0]?.accounts;

    assert.deepEqual(await checked(), before);
    await settle();
    await mock.db.exec(up);
    assert.deepEqual(await checked(), after);
    await settle();
    await mock.query('select public.record_net_worth($1)', [owner]);
    assert.equal((await mock.query('select reserved_cents::int as r from public.net_worth_snapshots'))[0].r, 500);
    const arrival = async () => (await mock.query(
      'select reserve_arrived_cents::int as value, reserve_arrived_on is not null as dated from public.pluggy_items'))[0];
    assert.deepEqual(await arrival(), { value: 500, dated: true });
    // Only the first day is kept.
    await mock.query("update public.pluggy_accounts set reserved_parts = '{900}'");
    await mock.query('select public.record_net_worth($1)', [owner]);
    assert.deepEqual(await arrival(), { value: 500, dated: true });

    await mock.db.exec(down);
    assert.deepEqual(await checked(), before);
    await mock.query('delete from public.net_worth_snapshots');
    await settle();
    await mock.query('select public.record_net_worth($1)', [owner]);
    assert.equal(await day(), 2000);

    await mock.db.exec(up);
    assert.deepEqual(await checked(), after);
  } finally {
    await mock.db.close();
  }
});
