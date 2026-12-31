// Compra e resgate de Tesouro Direto são investimento, nunca despesa nem receita: o mapeamento, a correção do que já
// está gravado e o painel de verdade contra o banco de mentira. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';
import { todayInSaoPaulo, withPanel } from '../backend/fakePanel.mjs';

const { mapTransaction } = await import('./mapping.ts');
const { syncItem } = await import('./sync.ts');
const { inferCategory } = await import('../frontend/merchants.ts');

const itemId = '11111111-1111-4111-8111-111111111111';

const mapped = (description, amount, { category, learned } = {}) => {
  const row = mapTransaction({ id: 'x', date: '2026-11-16', description, amount, category }, { type: 'BANK', owner: 'PESSOA FICTICIA' },
    { closingDay: null, dueDay: null, purchasesNegative: false, categorize: (text) => learned ?? inferCategory(text), learned: () => learned });
  return [row.kind, row.category, row.amount_cents];
};

test('a Tesouro Direto purchase taken from the account is an investment, however the bank writes it', () => {
  for (const description of [
    'Debito Online Td - Prot.000000000 Selic 2029', 'DEBITO ONLINE TD - PROT.1 IPCA 2035', 'Aplicacao Tesouro Direto',
    'Aplicação TD', 'TESOURO PREFIXADO 2029', 'Compra Tesouro IPCA+ com Juros Semestrais 2040', 'TD SELIC 2029',
    'Tesouro RendA+ 2045', 'Compra Tesouro Educa+ 2035', 'TED TESOURODIRETO',
  ]) {
    assert.deepEqual(mapped(description, -100), ['investment', 'Investimentos', -10000], description);
  }
});

test('a Tesouro Direto redemption is not income', () => {
  for (const description of [
    'Credito Online Td - Prot.000000000 Selic 2029', 'Resgate Tesouro Direto', 'Resgate TD', 'Vencimento Tesouro Prefixado 2027',
    'Venda Tesouro IPCA+ 2035', 'Resgate Tesouro IPCA+ com Juros Semestrais',
  ]) {
    assert.deepEqual(mapped(description, 100), ['investment', 'Investimentos', 10000], description);
    assert.deepEqual(mapped(description, 100, { category: 'Investments' }), ['investment', 'Investimentos', 10000], description);
  }
});

test('interest the bond pays is still income, and its fees and taxes are still spending', () => {
  assert.equal(mapped('Juros Tesouro IPCA+ 2035', 10)[0], 'income');
  assert.equal(mapped('Cupom Tesouro Prefixado', 10)[0], 'income');
  assert.equal(mapped('Rendimentos Tesouro Selic', 10)[0], 'income');
  assert.equal(mapped('Taxa de custodia Tesouro Direto', -10)[0], 'expense');
  assert.equal(mapped('GRU Tesouro Nacional', -10)[0], 'expense');
  assert.equal(mapped('IOF Tesouro Selic', -10)[0], 'expense');
  assert.equal(mapped('Pagamento Secretaria do Tesouro', 10)[0], 'income');
});

test('a merchant with td or tesouro in the name stays an ordinary purchase', () => {
  for (const description of [
    'Compra no debito LOJA TD BIKES', 'Pix enviado - Padaria Tesouro', 'Tesouros do Mar Restaurante', 'MTD SERVICOS',
    'Mercado Exemplo Ltda', 'Compra no debito TD', 'Debito automatico Seguro Tesouro Familiar',
  ]) {
    assert.equal(mapped(description, -100)[0], 'expense', description);
  }
});

test('the category the person taught for that description wins', () => {
  assert.deepEqual(mapped('Aplicacao Tesouro Direto', -100, { learned: 'Compras' }), ['expense', 'Compras', -10000]);
  assert.deepEqual(mapped('Resgate Tesouro Direto', 100, { learned: 'Investimentos' }), ['investment', 'Investimentos', 10000]);
});

const serviceClient = (mock, broken = () => false) => createClient('http://supabase.ficticio', 'service-ficticia', {
  auth: { persistSession: false }, db: { retry: false },
  global: { fetch: async (input, init) => {
    const request = new Request(input, init);
    if (broken(request)) return Response.json({ code: '57014', message: 'fora do ar' }, { status: 500 });
    return mock.fetch(new URL(request.url), request.method, request.headers, await request.text());
  } },
});

/** A bank that answers with nothing new: what is already stored is out of the window it sends. */
const quietBank = {
  item: async () => ({ id: itemId, status: 'UPDATED', executionStatus: 'SUCCESS', products: ['TRANSACTIONS'], connector: { id: 1, name: 'Banco Fictício' } }),
  accounts: async () => [{ id: 'conta', type: 'BANK', name: 'Conta', balance: 100, owner: 'PESSOA FICTICIA' }],
  bills: async () => [],
  transactions: async () => [],
  investments: async () => [],
  investmentTransactions: async () => [],
  connector: async () => ({ id: 1, products: [] }),
};

const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** A connected account holding entries imported long ago as ordinary spending and income. */
async function environment(rows) {
  const mock = await mockSupabase();
  const outage = { writes: false };
  const db = serviceClient(mock, (request) => outage.writes && request.method === 'PATCH' && request.url.includes('/transactions?'));
  await mock.query('insert into public.pluggy_items(user_id, item_id, connector_name) values ($1,$2,$3)', [owner, itemId, 'Banco Fictício']);
  const sync = async () => {
    await syncItem(db, quietBank, owner, itemId);
    assert.equal(JSON.stringify(mock.failures), '[]');
  };
  await sync();
  const [{ account_id: account }] = await mock.query('select account_id from public.pluggy_accounts');
  for (const [index, [description, cents, category = 'Sem categoria', { source = 'pluggy', categorySource = null } = {}]] of rows.entries()) {
    await mock.query(`insert into public.transactions(user_id, account_id, occurred_on, description, amount_cents, kind, category, category_source, source, external_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [owner, account, daysAgo(40), description, cents, cents > 0 ? 'income' : 'expense', category, categorySource, source, `old-${index}`]);
  }
  const stored = async () => (await mock.query('select description, kind, category from public.transactions order by external_id'))
    .map((row) => [row.description, row.kind, row.category]);
  const fixes = () => mock.query("select old, new from public.data_fixes where fix = 'treasury' order by id");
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
  return { mock, sync, stored, fixes, asOwner, outage };
}

test('the next sync corrects what was already stored, however old, and only that', async () => {
  const e = await environment([
    ['Debito Online Td - Prot.000000001 Selic 2029', -100000],
    ['Resgate Tesouro Direto', 50000, 'Investimentos'],
    ['Aplicacao TD IPCA 2035', -2000, 'Tarifas e impostos', { categorySource: 'ai' }],
    ['Juros Tesouro IPCA+ 2035', 300, 'Rendimentos'],
    ['Taxa de custodia Tesouro Direto', -100],
    ['Pix enviado - Padaria Tesouro', -1500, 'Alimentação'],
    ['Mercado Exemplo Ltda', -900],
    ['Aplicacao Tesouro Direto', -700, 'Sem categoria', { source: 'csv' }],
  ]);
  try {
    await e.sync();
    assert.deepEqual(await e.stored(), [
      ['Debito Online Td - Prot.000000001 Selic 2029', 'investment', 'Investimentos'],
      ['Resgate Tesouro Direto', 'investment', 'Investimentos'],
      ['Aplicacao TD IPCA 2035', 'investment', 'Investimentos'],
      ['Juros Tesouro IPCA+ 2035', 'income', 'Rendimentos'],
      ['Taxa de custodia Tesouro Direto', 'expense', 'Sem categoria'],
      ['Pix enviado - Padaria Tesouro', 'expense', 'Alimentação'],
      ['Mercado Exemplo Ltda', 'expense', 'Sem categoria'],
      ['Aplicacao Tesouro Direto', 'expense', 'Sem categoria'],
    ]);
    const fixes = await e.fixes();
    assert.equal(fixes.length, 3);
    assert.deepEqual(fixes.map((fix) => fix.old).sort((a, b) => a.category.localeCompare(b.category)), [
      { kind: 'income', category: 'Investimentos', category_source: null },
      { kind: 'expense', category: 'Sem categoria', category_source: null },
      { kind: 'expense', category: 'Tarifas e impostos', category_source: 'ai' },
    ]);
    await e.sync();
    assert.equal((await e.fixes()).length, 3);
  } finally {
    await e.mock.db.close();
  }
});

test('a category the person chose is never overwritten, and an undone correction stays undone', async () => {
  const e = await environment([
    ['Debito Online Td - Prot.000000002 Selic 2029', -100000],
    ['Aplicacao Tesouro Direto', -5000],
  ]);
  try {
    await e.asOwner("update public.transactions set category = 'Compras' where external_id = 'old-1'");
    await e.sync();
    assert.deepEqual((await e.stored())[1], ['Aplicacao Tesouro Direto', 'expense', 'Compras']);
    // The person says in the app that the first one was spending after all, without picking a category.
    await e.asOwner("update public.transactions set kind = 'expense' where external_id = 'old-0'");
    await e.sync();
    assert.equal((await e.stored())[0][1], 'expense');
    assert.equal((await e.fixes()).length, 1);
  } finally {
    await e.mock.db.close();
  }
});

test('a correction that could not be written does not fail the sync and is done by the next one', async () => {
  const e = await environment([['Debito Online Td - Prot.000000004 Selic 2029', -100000]]);
  try {
    e.outage.writes = true;
    await e.sync();
    assert.equal((await e.stored())[0][1], 'expense');
    e.outage.writes = false;
    await e.sync();
    assert.equal((await e.stored())[0][1], 'investment');
    const fixes = await e.fixes();
    assert.equal(fixes.length, 1);
    assert.deepEqual(fixes[0].old, { kind: 'expense', category: 'Sem categoria', category_source: null });
  } finally {
    await e.mock.db.close();
  }
});

test('on the dashboard the purchase leaves the month result and nothing is counted twice in the net worth', async () => {
  const month = todayInSaoPaulo().slice(0, 7);
  await withPanel(async ({ mock, account, owner: user }) => {
    await mock.query('insert into public.pluggy_items(user_id, item_id, connector_name) values ($1,$2,$3)', [user, itemId, 'Banco Fictício']);
    await mock.query('insert into public.pluggy_accounts(user_id, item_id, pluggy_account_id, account_id, balance_cents) values ($1,$2,$3,$4,$5)',
      [user, itemId, 'conta', account, 10000]);
    await mock.query(`insert into public.investments(user_id, name, value_cents, as_of) values ($1, 'Tesouro Selic 2029', 100000, $2)`,
      [user, todayInSaoPaulo()]);
    await mock.query(`insert into public.transactions(user_id, account_id, occurred_on, description, amount_cents, kind, category, source, external_id) values
      ($1,$2,$3,'Salario ficticio',300000,'income','Salário','pluggy','s'), ($1,$2,$3,'Debito Online Td - Prot.000000003 Selic 2029',-100000,'expense','Sem categoria','pluggy','t')`,
    [user, account, `${month}-01`]);
    await mock.query('select public.record_net_worth($1)', [user]);
  }, async ({ service, mock }) => {
    const before = await service.dashboard(month);
    await syncItem(serviceClient(mock), quietBank, owner, itemId);
    const after = await service.dashboard(month);
    assert.equal(before.projectedSurplus, 200000);
    assert.equal(after.projectedSurplus, 300000);
    assert.deepEqual(after.investments, before.investments);
    assert.equal(after.investments.length, 1);
    assert.equal(before.netWorthHistory.length, 1);
    assert.deepEqual(after.netWorthHistory, before.netWorthHistory);
  });
});
