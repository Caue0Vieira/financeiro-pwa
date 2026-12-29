// Parcela que o banco anuncia nunca conta em dobro: a sincronização de verdade contra o banco de mentira (Postgres em
// memória com as migrations) e uma Pluggy de mentira. Dados fictícios.
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';

register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[a-z]+$/i.test(specifier)) return next(specifier + '.ts', context);
    return next(specifier, context);
  }
  export async function load(url, context, next) {
    if (/\\.(svg|png|webp)(\\?.*)?$/.test(url)) return { format: 'module', source: 'export default ""', shortCircuit: true };
    return next(url, context);
  }`));
const { syncItem, arrivedInstallments } = await import('./sync.ts');

const itemId = '11111111-1111-4111-8111-111111111111';
const when = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10) + 'T15:00:00.000Z';
/** Installment `n` of 4 of a fictitious purchase; the ones ahead come as PENDING. */
const part = (id, n, days, amount = 100) => ({ id, date: when(days), description: 'LOJA PARCELADA', amount,
  status: days > 0 ? 'PENDING' : 'POSTED', creditCardMetadata: { installmentNumber: n, totalInstallments: 4 } });
const announced = [part('a1', 1, -5), part('a2', 2, 25), part('a3', 3, 55), part('a4', 4, 85)];

async function environment(first, second) {
  const mock = await mockSupabase();
  let earlierReads = 0;
  const db = createClient('http://supabase.ficticio', 'service-ficticia', {
    auth: { persistSession: false }, db: { retry: false },
    global: { fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'GET' && request.url.includes('installment_count=gt.1')) earlierReads++;
      return mock.fetch(new URL(request.url), request.method, request.headers, await request.text());
    } },
  });
  await mock.query('insert into public.pluggy_items(user_id, item_id, connector_name) values ($1,$2,$3)', [owner, itemId, 'Banco Fictício']);
  const bank = { list: first, other: second, status: 'UPDATED' };
  const pluggy = {
    item: async () => ({ id: itemId, status: bank.status, executionStatus: 'SUCCESS', products: ['TRANSACTIONS'], connector: { id: 1, name: 'Banco Fictício' } }),
    accounts: async () => (second ? ['cartao', 'outro'] : ['cartao']).map((id) => ({ id, type: 'CREDIT', name: id, balance: 100, creditData: {} })),
    bills: async () => [],
    transactions: async (id, { dateFrom } = {}) => bank[id === 'cartao' ? 'list' : 'other'].filter((tx) => !dateFrom || tx.date.slice(0, 10) >= dateFrom),
    investments: async () => [],
    investmentTransactions: async () => [],
    connector: async () => ({ id: 1, products: [] }),
  };
  const sync = async (list, other) => {
    if (list) bank.list = list;
    if (other) bank.other = other;
    await syncItem(db, pluggy, owner, itemId);
    assert.deepEqual(mock.failures, []);
  };
  /** "number:cents:status" of every card entry. */
  const rows = async () => (await mock.query(`select installment_number as n, -amount_cents as cents, status from public.transactions
    where card_id is not null order by installment_number nulls last, cents, status`)).map((r) => `${r.n}:${r.cents}:${r.status}`);
  await sync();
  /** Days go by: the entry, here and at the bank, gets old. */
  const age = (id, days) => mock.query('update public.transactions set occurred_on = current_date - $2::int where external_id = $1', [id, days]);
  return { mock, bank, sync, rows, age, earlierReads: () => earlierReads };
}
const plan = (...rows) => rows;
const planned = plan('1:10000:confirmed', '2:10000:planned', '3:10000:planned', '4:10000:planned');
const secondCharged = plan('1:10000:confirmed', '2:10000:confirmed', '3:10000:planned', '4:10000:planned');

test('the charge of an announced installment replaces it, under a new id and also while the bank still sends the old one', async () => {
  const charged = [part('a1', 1, -5), part('n2', 2, -1), part('a3', 3, 55), part('a4', 4, 85)];
  const both = [...charged, part('a2', 2, 25)];
  for (const [name, reads] of [['new id', [charged, charged]], ['old one still sent', [both, both, charged, charged]]]) {
    const e = await environment(announced);
    assert.deepEqual(await e.rows(), planned);
    for (const read of reads) {
      await e.sync(read);
      assert.deepEqual(await e.rows(), secondCharged, name);
    }
    await e.mock.db.close();
  }
  // Both already there on the first connection.
  const e = await environment(both);
  assert.deepEqual(await e.rows(), secondCharged);
  await e.sync();
  assert.deepEqual(await e.rows(), secondCharged);
  await e.mock.db.close();
});

test('two equal purchases stay two, charged or only announced', async () => {
  const other = [part('b1', 1, -3), part('b2', 2, 27), part('b3', 3, 57), part('b4', 4, 87)];
  const e = await environment([...announced, ...other]);
  const twice = planned.flatMap((row) => [row, row]);
  assert.deepEqual(await e.rows(), twice);
  await e.sync([part('a1', 1, -5), part('b1', 1, -3), part('x2', 2, -1), part('y2', 2, 0), part('a3', 3, 55), part('a4', 4, 85), part('b3', 3, 57), part('b4', 4, 87)]);
  assert.deepEqual(await e.rows(), ['1:10000:confirmed', '1:10000:confirmed', '2:10000:confirmed', '2:10000:confirmed', ...twice.slice(4)]);
  await e.mock.db.close();
  const ahead = await environment([...announced.slice(1), ...other.slice(1)]);
  assert.deepEqual(await ahead.rows(), twice.slice(2));
  await ahead.mock.db.close();
});

test('an announced installment the bank stops sending leaves: cancelled, paid early with a discount or charged with another amount', async () => {
  const cases = [
    ['cancelled', [part('a1', 1, -5), { id: 'est', date: when(0), description: 'ESTORNO LOJA PARCELADA', amount: -100, status: 'POSTED' }], ['1:10000:confirmed', 'null:-10000:confirmed']],
    ['discount', [part('a1', 1, -5), part('n2', 2, 0, 95), part('n3', 3, 0, 95), part('n4', 4, 0, 95)], ['1:10000:confirmed', '2:9500:confirmed', '3:9500:confirmed', '4:9500:confirmed']],
    ['other amount', [part('a1', 1, -5), part('n2', 2, -1, 100.06), part('a3', 3, 55), part('a4', 4, 85)], ['1:10000:confirmed', '2:10006:confirmed', '3:10000:planned', '4:10000:planned']],
  ];
  for (const [name, read, expected] of cases) {
    const e = await environment(announced);
    await e.sync(read);
    assert.deepEqual(await e.rows(), expected, name);
    await e.mock.db.close();
  }
});

test('nothing leaves on an incomplete read, nor what the user wrote on', async () => {
  const e = await environment(announced);
  e.bank.status = 'UPDATING';
  await e.sync([part('a1', 1, -5)]);
  assert.deepEqual(await e.rows(), planned);
  e.bank.status = 'UPDATED';
  await e.mock.query("update public.transactions set notes = 'garantia' where external_id = 'a3'");
  await e.sync();
  assert.deepEqual(await e.rows(), ['1:10000:confirmed', '3:10000:planned']);
  await e.mock.db.close();
});

test('a duplicate already stored undoes itself', async () => {
  const e = await environment(announced);
  await e.mock.query(`insert into public.transactions(user_id, card_id, source, external_id, kind, description, category, amount_cents, occurred_on, installment_number, installment_count)
    select user_id, card_id, source, 'n2', kind, description, category, amount_cents, current_date - 1, installment_number, installment_count from public.transactions where external_id = 'a2'`);
  await e.sync([part('a1', 1, -5), part('n2', 2, -1), part('a2', 2, 25), part('a3', 3, 55), part('a4', 4, 85)]);
  assert.deepEqual(await e.rows(), secondCharged);
  await e.mock.db.close();
});

test('the app cannot confirm by hand an installment the bank announced, so its charge does not come in twice', async () => {
  const e = await environment(announced);
  await e.mock.db.exec(`grant usage on schema public to authenticated; select set_config('request.jwt.claim.sub','${owner}',false); set role authenticated`);
  await e.mock.db.query("update public.transactions set status = 'confirmed', notes = 'vista' where external_id = 'a2'");
  const [saved] = (await e.mock.db.query("select status, notes from public.transactions where external_id = 'a2'")).rows;
  await e.mock.db.exec("reset role; select set_config('request.jwt.claim.sub','',false)");
  assert.deepEqual(saved, { status: 'planned', notes: 'vista' });
  await e.sync([part('a1', 1, -5), part('n2', 2, -1), part('a3', 3, 55), part('a4', 4, 85)]);
  assert.deepEqual(await e.rows(), secondCharged);
  await e.mock.db.close();
});

test('two equal purchases a while apart: the one installment of the older never stands for the newer', async () => {
  const half = (id, n, days) => ({ ...part(id, n, days, 50), creditCardMetadata: { installmentNumber: n, totalInstallments: 2 } });
  const expected = plan('1:5000:confirmed', '1:5000:confirmed', '2:5000:confirmed', '2:5000:planned');
  // A compra nova feita depois e antes da cobrança da 2ª parcela da antiga.
  for (const [a1, a2, b1, b2] of [[-34, -4, -2, 28], [-40, -4, -10, 20]]) {
    const old = [half('a1', 1, a1), half('a2', 2, a2)];
    const all = [...old, half('b1', 1, b1), half('b2', 2, b2)];
    // Tudo na primeira leitura, ou a compra nova só depois, já com a 1ª parcela da antiga fora da janela.
    for (const first of [all, old]) {
      const e = await environment(first);
      if (first === old) await e.sync(all);
      assert.deepEqual(await e.rows(), expected, `entra (${a2}, ${b1}, ${first.length})`);
      await e.sync(all);
      await e.sync(all);
      assert.deepEqual(await e.rows(), expected, `fica (${a2}, ${b1}, ${first.length})`);
      await e.mock.db.close();
    }
  }
});

test('an installment paid early stays one, also when the bank still announces it and an earlier one is charged later', async () => {
  const still = (id, n, days) => ({ ...part(id, n, days), status: 'PENDING' });
  const charged = [part('a1', 1, -61), part('a2', 2, -31)];
  const [third, fourth, early] = [still('a3', 3, -1), still('a4', 4, 29), part('x4', 4, -3)];
  const e = await environment([...charged, third, fourth]);
  const fourths = async () => (await e.rows()).filter((row) => row.startsWith('4:'));
  for (const read of [[...charged, early, third, fourth], [...charged, early, part('a3', 3, -1), fourth], null]) {
    await e.sync(read);
    assert.deepEqual(await fourths(), ['4:10000:confirmed']);
  }
  await e.mock.db.close();
});

test('charge dates that slide across the end of a month are still the same purchase', () => {
  const entry = (external_id, n, occurred_on, status = 'confirmed') => ({ external_id, installment_number: n, installment_count: 3,
    occurred_on, amount_cents: -5000, description: 'LOJA FICTICIA', status });
  const held = [entry('c1', 1, '2027-01-01'), entry('c2', 2, '2027-01-31'), entry('p3', 3, '2027-03-01', 'planned')]
    .map((row) => ({ ...row, id: row.external_id, source: 'pluggy' }));
  const charge = entry('c3', 3, '2027-02-28');
  const arrived = [];
  assert.deepEqual(arrivedInstallments([charge, entry('p3', 3, '2027-03-01', 'planned')], [charge], held, arrived), []);
  assert.deepEqual(arrived.map(({ id, external_id }) => [id, external_id]), [['p3', 'c3']]);
});

test('with two equal purchases, one paid early and still announced, the number never has a third entry', async () => {
  const still = (id, n, days) => ({ ...part(id, n, days), status: 'PENDING' });
  const old = [part('a1', 1, -91), part('a2', 2, -61), part('a3', 3, -31)];
  const recent = [part('b1', 1, -41), part('b2', 2, -11), still('b3', 3, 19)];
  const [oldFourth, newFourth] = [still('a4', 4, -1), still('b4', 4, 49)];
  const e = await environment([...old, ...recent, oldFourth, newFourth]);
  const fourths = async () => (await e.rows()).filter((row) => row.startsWith('4:'));
  const early = part('x4', 4, -10);
  await e.sync([...old, ...recent, early, oldFourth, newFourth]);
  assert.equal((await fourths()).length, 2);
  for (const read of [[...old, ...recent, early, part('a4', 4, -1), newFourth], null]) {
    await e.sync(read);
    assert.deepEqual(await fourths(), ['4:10000:confirmed', '4:10000:confirmed']);
  }
  await e.mock.db.close();
});

test('days later, an early payment that left the read window still stands for the announcement: one read more, none on a plain day', async () => {
  const still = (id, n, days) => ({ ...part(id, n, days), status: 'PENDING' });
  const purchase = (p) => [part(`${p}1`, 1, -61), part(`${p}2`, 2, -31), still(`${p}3`, 3, -1), still(`${p}4`, 4, 29)];
  for (const cards of [['a'], ['a', 'b']]) {
    const [first, second] = cards.map(purchase);
    const e = await environment(first, second);
    await e.sync();
    assert.equal(e.earlierReads(), 0, 'a plain day');
    const paid = cards.map((p) => [...purchase(p), part(`x${p}`, 4, -3)]);
    await e.sync(...paid);
    for (const p of cards) await e.age(`x${p}`, 20);
    const later = cards.map((p) => [...purchase(p), part(`x${p}`, 4, -20)]);
    for (let day = 0; day < 2; day++) {
      const before = e.earlierReads();
      await e.sync(...later);
      assert.deepEqual((await e.rows()).filter((row) => row.startsWith('4:')), cards.map(() => '4:10000:confirmed'));
      assert.equal(e.earlierReads() - before, 1, 'one for all cards');
    }
    await e.mock.db.close();
  }
});

test('a finished purchase from months ago does not stand for the installments of a new equal one', async () => {
  const finished = [-300, -270, -240, -210].map((days, i) => part(`v${i + 1}`, i + 1, days));
  const e = await environment(finished);
  // The new one shows up with its first charge already out of reach.
  await e.sync([...finished, ...[2, 3, 4].map((n) => ({ ...part(`n${n}`, n, (n - 1) * 30 - 20), status: 'PENDING' }))]);
  assert.deepEqual((await e.rows()).filter((row) => row.endsWith('planned')), ['2:10000:planned', '3:10000:planned', '4:10000:planned']);
  await e.mock.db.close();
});
