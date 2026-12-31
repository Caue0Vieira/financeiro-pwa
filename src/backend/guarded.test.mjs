// O painel de verdade com dinheiro guardado no banco: aparece, soma uma vez só no patrimônio e não mexe no saldo,
// no mês nem no resultado. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays } from '../date.ts';
import { netWorth, netWorthChange, netWorthGaps, netWorthSeries } from '../netWorth.ts';
import { todayInSaoPaulo, withPanel } from './fakePanel.mjs';

const today = todayInSaoPaulo();
const month = today.slice(0, 7);

/**
 * Two connections. Alfa tells what it keeps set aside (`parts`, in cents; null when it doesn't);
 * Beta says it keeps some and never sends a value. Both have money taken into savings pots.
 */
async function banks({ mock, account, owner }, { parts = [40000, 30000], inBalance = false } = {}) {
  const [{ id: other }] = await mock.query("insert into public.accounts(user_id, name) values ($1, 'Conta Beta') returning id", [owner]);
  for (const [item, name, id, balance, held, counted] of [
    ['item-alfa', 'Banco Alfa', account, 10000, parts, inBalance],
    ['item-beta', 'Banco Beta', other, 5000, null, false],
  ]) {
    await mock.query("insert into public.pluggy_items(user_id, item_id, connector_name, investments_status) values ($1,$2,$3,'reconnect')",
      [owner, item, name]);
    await mock.query(`insert into public.pluggy_accounts(user_id, item_id, pluggy_account_id, account_id, balance_cents, has_reserve,
      reserved_parts, reserved_at, reserved_in_balance) values ($1,$2,$3,$4,$5,true,$6::text::bigint[],$7,$8)`,
    [owner, item, `pa-${item}`, id, balance, held && `{${held.join(',')}}`, held && '2026-12-31T12:00:00Z', counted]);
    await mock.query(`insert into public.transactions(user_id, account_id, occurred_on, description, amount_cents, kind, category, source)
      values ($1,$2,$3,'Dinheiro reservado',-2000,'transfer','Cofrinho','pluggy')`, [owner, id, `${month}-01`]);
  }
  await mock.query(`insert into public.transactions(user_id, account_id, occurred_on, description, amount_cents, kind, category, source)
    values ($1,$2,$3,'Salário fictício',300000,'income','Salário','pluggy')`, [owner, account, `${month}-01`]);
}

/** What the app shows for that setup. */
async function shown(options, prepare, rewrite) {
  let data;
  let stored;
  await withPanel(async (panel) => {
    await banks(panel, options);
    await prepare?.(panel);
  }, async ({ service, mock }) => {
    data = await service.dashboard(month);
    await mock.query('select public.record_net_worth(id) from auth.users');
    [stored] = await mock.query('select reserved_cents::int as reserved from public.net_worth_snapshots where snapshot_on = $1', [today]);
    // The fake database can't answer the list of bank matches (it embeds the transaction); every other query must pass.
    assert.deepEqual(mock.failures.filter((failure) => !failure.includes('/bank_matches?')), []);
  }, rewrite);
  const named = (name) => data.accounts.find((account) => account.name === name);
  return { data, stored: stored.reserved, alfa: named('Conta Fictícia'), beta: named('Conta Beta'), worth: netWorth(data), gaps: netWorthGaps(data.banks) };
}

const insert = (investments) => async ({ mock, owner }) => {
  for (const [item, subtype, value] of investments) {
    await mock.query(`insert into public.investments(user_id, name, value_cents, as_of, pluggy_item_id, pluggy_subtype)
      values ($1, 'Aplicação fictícia', $2, $3, $4, $5)`, [owner, value, today, item, subtype]);
  }
};

test('the reserve shows on its bank, counts once in the net worth and stays out of the balance and of the month', async () => {
  const { data, alfa, beta, worth, gaps, stored } = await shown();
  assert.deepEqual([alfa.reserve.cents, alfa.reserve.counted], [70000, 70000]);
  assert.ok(alfa.reserve.at);
  assert.equal(alfa.balance, 10000);
  assert.deepEqual([worth.accounts, worth.reserved, worth.total], [15000, 70000, 85000]);
  assert.equal(stored, 70000);
  // Beta gave no value: nothing is made up, and only it is still said to be missing.
  assert.equal(beta.reserve, undefined);
  assert.deepEqual(gaps.pots, ['Banco Beta']);
  assert.deepEqual(gaps.old, []);

  const without = await shown({ parts: null });
  assert.equal(without.alfa.reserve, undefined);
  assert.equal(without.stored, null, 'no value is not zero');
  assert.deepEqual(without.gaps.pots.sort(), ['Banco Alfa', 'Banco Beta']);
  assert.equal(without.worth.total, 15000);
  assert.equal('reserved' in without.worth, false);
  for (const figure of ['projectedSurplus', 'received', 'expenses', 'toPay', 'cashIn', 'cashOut', 'saved', 'invested']) {
    assert.equal(data[figure], without.data[figure], figure);
  }
});

test('a reserve the bank also sends as a CDB is counted once', async () => {
  // One of the two parts, a few cents of interest apart.
  const one = await shown({}, insert([['item-alfa', 'CDB', 40100]]));
  assert.deepEqual([one.alfa.reserve.cents, one.alfa.reserve.counted], [70000, 30000]);
  assert.equal(one.worth.total, 15000 + 40100 + 30000);
  assert.equal(one.stored, 30000);
  // A single CDB holding both, and one CDB per remuneration band.
  assert.equal((await shown({}, insert([['item-alfa', 'CDB', 70200]]))).alfa.reserve.counted, 0);
  assert.equal((await shown({ parts: [70000] }, insert([['item-alfa', 'CDB', 45000], ['item-alfa', 'CDB', 25000]]))).alfa.reserve.counted, 0);
  // Another bank's CDB, or another kind of investment, is other money.
  const other = await shown({}, insert([['item-beta', 'CDB', 40000], ['item-alfa', 'LCI', 30000]]));
  assert.equal(other.alfa.reserve.counted, 70000);
});

test('a balance that already counts the reserve does not count it again', async () => {
  const { alfa, worth } = await shown({ parts: [4000], inBalance: true });
  assert.deepEqual([alfa.reserve.cents, alfa.reserve.counted], [4000, 0]);
  assert.equal(worth.total, 15000);
});

test('a reserve that was emptied leaves the total, with no warning about it', async () => {
  const { alfa, worth, gaps } = await shown({ parts: [] });
  assert.deepEqual([alfa.reserve.cents, alfa.reserve.counted], [0, 0]);
  assert.equal(worth.total, 15000);
  assert.deepEqual(gaps.pots, ['Banco Beta']);
});

test('the day the reserve starts counting is a step, not a gain', async () => {
  const { data, worth } = await shown({}, async ({ mock, owner }) => {
    await mock.query(`insert into public.net_worth_snapshots(user_id, snapshot_on, accounts_cents, investments_cents, cards_cents)
      values ($1,$2,12000,0,0)`, [owner, addDays(today, -1)]);
    // The sync's snapshot records what each connection brought the first time.
    await mock.query('select public.record_net_worth($1)', [owner]);
  });
  const series = netWorthSeries(data.netWorthHistory, worth, today);
  assert.equal(series[0].reserved, undefined, 'no history is made up');
  // Only the connection that told a value has arrived.
  assert.deepEqual(data.reserveArrivals, [{ date: today, value: 70000 }]);
  assert.equal(netWorthChange(series, data.reserveArrivals).change, 3000, 'only what the accounts moved');
});

test('a value the bank stopped sending stays, and the total is said to be incomplete', async () => {
  const { alfa, worth, gaps } = await shown({}, async ({ mock }) => {
    await mock.query("update public.pluggy_accounts set reserved_stale = true where item_id = 'item-alfa'");
  });
  assert.deepEqual([alfa.reserve.counted, alfa.reserve.stale], [70000, true]);
  assert.equal(worth.total, 85000);
  assert.deepEqual(gaps.old, ['Banco Alfa']);
});

test('the app keeps working on a database without the migration', async () => {
  const { alfa, worth, gaps } = await shown({}, undefined, (target, request, answer) => (target.pathname.endsWith('/bank_reserves')
    ? Response.json({ code: '42P01', message: 'relation does not exist' }, { status: 404 }) : answer()));
  assert.equal(alfa.reserve, undefined);
  assert.equal(worth.total, 15000);
  assert.deepEqual(gaps.pots.sort(), ['Banco Alfa', 'Banco Beta']);
});
