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
  const before = [0, 0, false, false, false, false];
  const after = [4, 1, true, true, true, true];
  const item = '11111111-1111-4111-8111-111111111111';
  try {
    await mock.query("insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,$2,'Banco Fictício')", [owner, item]);
    const [{ id: account }] = await mock.query("insert into public.accounts(user_id, name) values ($1,'Conta Fictícia') returning id", [owner]);
    await mock.query("insert into public.pluggy_accounts(pluggy_account_id,user_id,item_id,account_id,balance_cents) values ('conta',$1,$2,$3,1000)",
      [owner, item, account]);
    const settle = () => mock.query('select public.settle_sync($1, $2::jsonb) as r', [owner, JSON.stringify([
      { pluggy_account_id: 'conta', balance: 2000, has_reserve: true, reserved: [500], reserved_at: '2026-12-31T12:00:00Z' }])]);
    const day = async () => (await mock.query('select accounts_cents::int as accounts from public.net_worth_snapshots'))[0]?.accounts;

    assert.deepEqual(await checked(), before);
    await settle();
    await mock.db.exec(up);
    assert.deepEqual(await checked(), after);
    await settle();
    await mock.query('select public.record_net_worth($1)', [owner]);
    assert.equal((await mock.query('select reserved_cents::int as r from public.net_worth_snapshots'))[0].r, 500);
    const arrival = async () => (await mock.query(
      'select arrived_cents::int as value, arrived_on is not null as dated from public.reserve_arrivals'))[0];
    assert.deepEqual(await arrival(), { value: 500, dated: true });
    // Only the first day is kept.
    await mock.query("update public.pluggy_accounts set reserved_parts = '{900}'");
    await mock.query('select public.record_net_worth($1)', [owner]);
    assert.deepEqual(await arrival(), { value: 500, dated: true });

    // Only the server writes the arrival: the owner reads it, another account and a visitor don't.
    await mock.db.exec('grant usage on schema public to authenticated, anon');
    const as = async (role, user, sql) => {
      await mock.db.exec(`select set_config('request.jwt.claim.sub','${user}',false); set role ${role}`);
      try {
        return (await mock.db.query(sql)).rows.length;
      } catch {
        return 'refused';
      } finally {
        await mock.db.exec('reset role');
      }
    };
    const seen = 'select 1 from public.reserve_arrivals';
    assert.equal(await as('authenticated', owner, seen), 1);
    assert.equal(await as('authenticated', '00000000-0000-4000-8000-00000000000b', seen), 0);
    assert.equal(await as('anon', '', seen), 'refused');
    for (const write of ['update public.reserve_arrivals set arrived_cents = 1', 'delete from public.reserve_arrivals',
      `insert into public.reserve_arrivals values ('${owner}', 'x', '${account}', '2026-01-01', 1)`]) {
      assert.equal(await as('authenticated', owner, write), 'refused', write);
    }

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
