// O vencimento do cartão acompanha as faturas oficiais sem passar por cima do que o dono digitou: a sincronização de
// verdade contra o banco de mentira (Postgres em memória com as migrations) e uma Pluggy de mentira. Dados fictícios.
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
const { syncItem } = await import('./sync.ts');

const itemId = '11111111-1111-4111-8111-111111111111';
/** The 1st of the month `months` away from this one. */
const first = (months) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, 1)).toISOString().slice(0, 10);
};
const buy = (id, months) => ({ id, date: `${first(months)}T15:00:00.000Z`, description: `LOJA ${id}`, amount: 10, status: 'POSTED' });
const due = (...dates) => dates.map((date) => ({ id: date, dueDate: `${date}T00:00:00.000Z`, totalAmount: 10, payments: [] }));
// Dia 8 nos três: quinta, domingo e terça; a véspera foi dia útil em dois.
const eighth = due('2026-10-08', '2026-11-08', '2026-12-08');

/** A card the Worker creates with due day 7, as the bank's first answer says. */
async function environment(transactions = []) {
  const mock = await mockSupabase();
  const db = createClient('http://supabase.ficticio', 'service-ficticia', {
    auth: { persistSession: false }, db: { retry: false },
    global: { fetch: async (input, init) => {
      const request = new Request(input, init);
      return mock.fetch(new URL(request.url), request.method, request.headers, await request.text());
    } },
  });
  await mock.query('insert into public.pluggy_items(user_id, item_id, connector_name) values ($1,$2,$3)', [owner, itemId, 'Banco Fictício']);
  const bank = { bills: [], transactions };
  const pluggy = {
    item: async () => ({ id: itemId, status: 'UPDATED', executionStatus: 'SUCCESS', products: ['TRANSACTIONS'], connector: { id: 1, name: 'Banco Fictício' } }),
    accounts: async () => [{ id: 'cartao', type: 'CREDIT', name: 'Cartão', balance: 100, creditData: { balanceDueDate: '2026-12-07T15:00:00.000Z' } }],
    bills: async () => bank.bills,
    transactions: async (id, { dateFrom } = {}) => bank.transactions.filter((tx) => !dateFrom || tx.date.slice(0, 10) >= dateFrom),
    investments: async () => [],
    investmentTransactions: async () => [],
    connector: async () => ({ id: 1, products: [] }),
  };
  const sync = async (next = {}) => {
    Object.assign(bank, next);
    await syncItem(db, pluggy, owner, itemId);
    assert.equal(JSON.stringify(mock.failures), "[]");
  };
  const card = async () => (await mock.query(`select due_day as due, due_day_source as source, closing_day as closing,
    closing_day_source as closing_source from public.cards`))[0];
  const month = async (id) => (await mock.query('select invoice_month::text as m from public.transactions where external_id = $1', [id]))[0].m;
  const fixes = async () => Number((await mock.query("select count(*) as n from public.data_fixes where fix = 'due_day_bills'"))[0].n);
  /** Runs as the signed-in owner, as the app does. */
  const asOwner = async (sql, params) => {
    await mock.query("select set_config('request.jwt.claim.sub', $1, false)", [owner]);
    await mock.query('set role authenticated');
    try {
      return await mock.query(sql, params);
    } finally {
      await mock.query('reset role');
      await mock.query("select set_config('request.jwt.claim.sub', '', false)");
    }
  };
  await sync();
  return { mock, bank, sync, card, month, fixes, asOwner };
}
const before = { due: 7, source: 'bank', closing: 30, closing_source: 'estimate' };
const after = { due: 8, source: 'bills', closing: 1, closing_source: 'estimate' };

test('day 7 from the bank and official bills on the 8th: changed before the purchases are placed, once', async () => {
  const e = await environment([buy('velha', -3)]);
  assert.deepEqual(await e.card(), before);
  // Como numa leitura completa: a compra do dia 1º ainda não tinha vindo.
  await e.mock.query('update public.pluggy_accounts set synced_at = null');
  await e.mock.query('update public.pluggy_items set last_synced_at = null, history_synced_at = null');
  await e.sync({ bills: eighth, transactions: [buy('velha', -3), buy('nova', 0)] });
  assert.deepEqual(await e.card(), after);
  // Com o dia 7 a compra do dia 1º ia para a fatura seguinte. A de fatura já fechada não anda.
  assert.equal(await e.month('nova'), first(0));
  assert.equal(await e.month('velha'), first(-2));
  await e.sync();
  await e.sync();
  assert.deepEqual([await e.card(), await e.fixes(), await e.month('nova')], [after, 1, first(0)]);
  await e.mock.db.close();
});

test('a paid invoice keeps its purchases; an open one follows the new day', async () => {
  const e = await environment([buy('paga', 2), buy('aberta', 4)]);
  assert.deepEqual([await e.month('paga'), await e.month('aberta')], [first(3), first(5)]);
  const cardId = (await e.mock.query('select id from public.cards'))[0].id;
  const [account] = await e.mock.query("insert into public.accounts(user_id, name) values ($1,'Conta') returning id", [owner]);
  const [payment] = await e.mock.query(`insert into public.transactions(user_id, account_id, occurred_on, description, amount_cents, kind)
    values ($1,$2,current_date,'Pagamento',-1000,'card_payment') returning id`, [owner, account.id]);
  const [invoice] = await e.mock.query('insert into public.invoices(user_id, card_id, month, amount_cents) values ($1,$2,$3,1000) returning id', [owner, cardId, first(3)]);
  await e.mock.query('insert into public.invoice_payments(user_id, invoice_id, transaction_id, amount_cents, paid_on) values ($1,$2,$3,1000,current_date)',
    [owner, invoice.id, payment.id]);
  await e.sync({ bills: eighth });
  assert.deepEqual([(await e.card()).due, await e.month('paga'), await e.month('aberta')], [8, first(3), first(4)]);
  await e.mock.db.close();
});

test('undo brings the day back, and it is not changed again', async () => {
  const e = await environment();
  await e.sync({ bills: eighth });
  const [{ id }] = await e.mock.query('select id from public.cards');
  await e.asOwner('select public.undo_card_due_day($1)', [id]);
  const undone = { ...before, source: 'user' };
  assert.deepEqual(await e.card(), undone);
  await e.sync();
  assert.deepEqual(await e.card(), undone);
  await assert.rejects(e.asOwner('select public.undo_card_due_day($1)', [id]), /Não há ajuste/);
  // Só o servidor troca.
  await assert.rejects(e.asOwner('select public.follow_bills_due_day($1,$2,8)', [owner, id]), /permission denied/);
  await e.mock.db.close();
});

test('a day typed by the owner, one with no known origin and bills that disagree are left alone', async () => {
  const typed = await environment();
  await typed.asOwner('update public.cards set due_day = 9');
  await typed.asOwner('update public.cards set due_day = 7');
  assert.equal((await typed.card()).source, 'user');
  await typed.sync({ bills: eighth });
  assert.deepEqual([(await typed.card()).due, await typed.fixes()], [7, 0]);
  await typed.mock.db.close();

  const older = await environment();
  await older.mock.query('update public.cards set due_day_source = null');
  await older.sync({ bills: eighth });
  assert.deepEqual([(await older.card()).due, (await older.card()).source, await older.fixes()], [7, null, 0]);
  await older.mock.db.close();

  const mixed = await environment();
  await mixed.sync({ bills: due('2026-10-08', '2026-11-09', '2026-12-08') });
  assert.deepEqual([await mixed.card(), await mixed.fixes()], [before, 0]);
  await mixed.mock.db.close();
});

test('undo still counts after the bank went back and forth: 7, 8 and 7 again', async () => {
  const e = await environment();
  await e.sync({ bills: eighth });
  await e.sync({ bills: [...eighth, ...due('2027-01-07', '2027-02-07', '2027-03-07')] });
  assert.equal((await e.card()).due, 7);
  const [{ id }] = await e.mock.query('select id from public.cards');
  await e.asOwner('select public.undo_card_due_day($1)', [id]);
  assert.deepEqual([(await e.card()).due, (await e.card()).source], [7, 'user']);
  await e.sync({ bills: [...eighth, ...due('2027-04-08', '2027-05-08', '2027-06-08')] });
  assert.equal((await e.card()).due, 7);
  await e.mock.db.close();
});
