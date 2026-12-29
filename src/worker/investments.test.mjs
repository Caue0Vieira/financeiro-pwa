import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appliedFrom, leavesGap, assetClassOf, mapInvestment, mapMovement, movementKindOf, syncInvestments, yieldTerms } from './investments.ts';
import { investmentFromRow, noMarketData, withAnalysis } from '../backend/investmentData.ts';
import { marketRefreshDue, refreshMarketData, refreshMarketRates, refreshTreasuryPrices } from './marketData.ts';
import { saoPauloDate } from './mapping.ts';
import { PluggyError } from './pluggy.ts';

/**
 * In-memory stand-in for the Supabase client: select/update/delete with eq and in filters, and
 * upsert on a unique key. Every table's unique keys are the ones of the real schema.
 */
function memoryDb(seed = {}) {
  const tables = { investments: [], investment_movements: [], investment_valuations: [], pluggy_items: [], market_rates: [], treasury_prices: [], market_refresh_log: [], ...seed };
  let clock = 0;
  const keys = {
    investments: ['user_id', 'external_id'],
    investment_movements: ['user_id', 'external_id'],
    market_rates: ['series', 'ref_date'],
    treasury_prices: ['bond', 'matures_on', 'ref_date'],
    market_refresh_log: ['source'],
  };
  const matches = (row, filters) => filters.every(([op, column, value]) =>
    op === 'eq' ? row[column] === value : op === 'in' ? value.includes(row[column]) : op === 'lt' ? row[column] < value : op === 'gte' ? row[column] >= value : true);
  // The database trigger that keeps each balance as a valuation.
  const valued = (row) => {
    const rows = tables.investment_valuations;
    const found = rows.find((entry) => entry.investment_id === row.id && entry.snapshot_on === row.as_of);
    if (found) found.value_cents = row.value_cents;
    else rows.push({ user_id: row.user_id, investment_id: row.id, snapshot_on: row.as_of, value_cents: row.value_cents });
  };
  const from = (table) => {
    const q = { action: 'select', filters: [], returning: false, order: null, limit: null };
    const run = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      const rows = (tables[table] ??= []);
      let result = [];
      if (q.action === 'upsert') {
        for (const payload of q.payload) {
          const key = q.onConflict.split(',');
          const found = rows.find((row) => key.every((column) => row[column] === payload[column] && payload[column] != null));
          if (found) { Object.assign(found, payload); result.push(found); }
          else {
            const added = { id: `${table}-${++clock}`, ...payload };
            rows.push(added);
            result.push(added);
          }
          if (table === 'investments') valued(result.at(-1));
        }
      } else {
        const hit = rows.filter((row) => matches(row, q.filters));
        if (q.action === 'update') hit.forEach((row) => { Object.assign(row, q.payload); if (table === 'investments' && 'value_cents' in q.payload) valued(row); });
        if (q.action === 'delete') tables[table] = rows.filter((row) => !hit.includes(row));
        result = hit;
      }
      if (q.order) result = [...result].sort((a, b) => String(b[q.order]).localeCompare(String(a[q.order])));
      if (q.limit) result = result.slice(0, q.limit);
      if (q.action !== 'select' && !q.returning) return { data: null, error: null };
      return { data: result, error: null };
    };
    const chain = {
      select() { if (q.action !== 'select') q.returning = true; return chain; },
      upsert(payload, options) { q.action = 'upsert'; q.payload = Array.isArray(payload) ? payload : [payload]; q.onConflict = options.onConflict; assert.equal(options.onConflict, keys[table].join(',')); return chain; },
      update(payload) { q.action = 'update'; q.payload = payload; return chain; },
      delete() { q.action = 'delete'; return chain; },
      eq(column, value) { q.filters.push(['eq', column, value]); return chain; },
      in(column, value) { q.filters.push(['in', column, value]); return chain; },
      lt(column, value) { q.filters.push(['lt', column, value]); return chain; },
      gte(column, value) { q.filters.push(['gte', column, value]); return chain; },
      order(column) { q.order = column; return chain; },
      limit(count) { q.limit = count; return chain; },
      then(resolve, reject) { return run().then(resolve, reject); },
    };
    return chain;
  };
  return { tables: () => tables, from };
}

const user = 'user-1';
const item = { id: 'item-1', status: 'UPDATED', products: ['ACCOUNTS', 'INVESTMENTS'], connector: { id: 7, name: 'Banco Fictício' } };

// Shapes follow docs.pluggy.ai/docs/investments: Open Finance sends the profit and rate fields as null.
const nulls = { amountProfit: null, annualRate: null, lastMonthRate: null, lastTwelveMonthsRate: null };
const cdb = { ...nulls, id: 'inv-cdb', name: 'CDB Banco Fictício 110% CDI', type: 'FIXED_INCOME', subtype: 'CDB', date: '2026-12-18T00:00:00.000Z',
  amount: 10_500.1, balance: 10_450.33, amountOriginal: 10_000, rate: 110, rateType: 'CDI', fixedAnnualRate: null,
  issueDate: '2026-06-01T00:00:00.000Z', dueDate: '2028-06-01T00:00:00.000Z', status: 'ACTIVE', institution: { name: 'Banco Fictício S.A.' } };
const lci = { ...nulls, id: 'inv-lci', name: 'LCI Prefixada', type: 'FIXED_INCOME', subtype: 'LCI', date: '2026-12-18', balance: 5_200, amount: 5_200,
  rate: null, rateType: null, fixedAnnualRate: 12.5, issueDate: '2026-09-01', dueDate: '2027-09-01', status: 'ACTIVE' };
const treasury = { ...nulls, id: 'inv-tesouro', name: 'Tesouro IPCA+ 2035', type: 'FIXED_INCOME', subtype: 'TREASURY', date: '2026-12-18', balance: 5_300, amount: 5_300,
  quantity: 2, value: 2_650, rate: 6.1, rateType: 'IPCA', dueDate: '2035-05-15', status: 'ACTIVE' };
const stock = { ...nulls, id: 'inv-petr4', name: 'PETROBRAS PN', code: 'PETR4', type: 'EQUITY', subtype: 'STOCK', date: '2026-12-18', quantity: 100, value: 35, balance: 3_500, amount: 3_500, status: 'ACTIVE' };
const reit = { ...nulls, id: 'inv-fii', name: 'FII Fictício', code: 'XPTO11', type: 'EQUITY', subtype: 'REAL_ESTATE_FUND', balance: 1_000, amount: 1_000, status: 'ACTIVE' };
const fund = { ...nulls, id: 'inv-fund', name: 'Fundo Multimercado', code: '12.345.678/0001-90', type: 'MUTUAL_FUND', subtype: 'MULTIMARKET_FUND', balance: 2_000, amount: 2_000, status: 'ACTIVE' };
const sold = { ...nulls, id: 'inv-sold', name: 'CDB Resgatado', type: 'FIXED_INCOME', subtype: 'CDB', balance: 0, amount: 0, status: 'TOTAL_WITHDRAWAL' };

const buy = (id, date, amount) => ({ id, date, type: 'BUY', amount, netAmount: amount, movementType: 'DEBIT' });
const sell = (id, date, amount) => ({ id, date, type: 'SELL', amount, netAmount: amount });
const transactionsOf = {
  'inv-cdb': [buy('tx-1', '2026-06-01', 6_000), buy('tx-2', '2026-08-10', 4_000), { id: 'tx-tax', date: '2026-08-10', type: 'TAX', amount: 3 },
    { id: 'tx-int', date: '2026-09-30', type: 'INTEREST', amount: 120.5 }],
  'inv-petr4': [buy('tx-3', '2026-03-02', 3_000), { id: 'tx-4', date: '2026-05-05', type: 'SELL', amount: 500, netAmount: 498 }],
};

function pluggyFake({ investments = [cdb], transactions = transactionsOf, connectorProducts = ['INVESTMENTS'], failInvestments } = {}) {
  const calls = { investments: 0, transactions: [], connector: 0 };
  return {
    calls,
    investments: async () => {
      calls.investments++;
      if (failInvestments) throw failInvestments;
      return investments;
    },
    investmentTransactions: async (id) => {
      calls.transactions.push(id);
      return transactions[id] ?? [];
    },
    connector: async (id) => {
      calls.connector++;
      return { id, products: connectorProducts };
    },
  };
}
const seedItem = () => [{ item_id: 'item-1', user_id: user }];

test('Pluggy classes, terms and movements are mapped without any manual step', () => {
  assert.deepEqual([['FIXED_INCOME'], ['EQUITY', 'STOCK'], ['EQUITY', 'REAL_ESTATE_FUND'], ['ETF'], ['MUTUAL_FUND'], ['SECURITY', 'PGBL'], ['COE'], ['OTHER']]
    .map(([type, subtype]) => assetClassOf(type, subtype)), ['fixed_income', 'stock', 'fund', 'fund', 'fund', 'fund', 'other', 'other']);
  assert.deepEqual(yieldTerms(cdb, 'fixed_income'), { indexer: 'cdi', ratePct: 110 });
  assert.deepEqual(yieldTerms(lci, 'fixed_income'), { indexer: 'prefixed', ratePct: 12.5 });
  assert.deepEqual(yieldTerms(treasury, 'fixed_income'), { indexer: 'ipca', ratePct: 6.1 });
  assert.deepEqual(yieldTerms({ ...cdb, rate: null, fixedAnnualRate: 13.4 }, 'fixed_income'), { indexer: 'prefixed', ratePct: 13.4 });
  assert.deepEqual(yieldTerms({ ...cdb, rate: null, fixedAnnualRate: null }, 'fixed_income'), { indexer: null, ratePct: null });
  assert.deepEqual(yieldTerms({ ...stock, rate: 5 }, 'stock'), { indexer: null, ratePct: null });
  assert.deepEqual(yieldTerms({ ...cdb, rateType: 'IGPM' }, 'fixed_income'), { indexer: 'other', ratePct: 110 });
  assert.deepEqual(['BUY', 'SELL', 'AMORTIZATION', 'INTEREST', 'TAX'].map((type) => movementKindOf({ type })),
    ['contribution', 'withdrawal', 'withdrawal', 'distribution', null]);
  assert.equal(movementKindOf({ type: 'TRANSFER', movementType: 'CREDIT' }), 'contribution');
  assert.equal(movementKindOf({ type: 'TRANSFER' }), null);
  assert.deepEqual(mapMovement({ id: 'x', date: '2026-01-02T00:00:00Z', type: 'SELL', amount: 100, netAmount: 98.5 }), { external_id: 'x', occurred_on: '2026-01-02', kind: 'withdrawal', amount_cents: 9850,
    pluggy_type: 'SELL', quantity: null, unit_price: null, gross_cents: 10000, fees_cents: null });
  assert.deepEqual(mapMovement({ id: 'y', date: '2026-01-02', type: 'BUY', quantity: 7, value: 32.15, amount: 225.05,
    expenses: { brokerageFee: 1.5, settlementFee: 0.06, incomeTax: 9, iof: 4, other: 3 } }),
  { external_id: 'y', occurred_on: '2026-01-02', kind: 'contribution', amount_cents: 22505,
    pluggy_type: 'BUY', quantity: 7, unit_price: 32.15, gross_cents: 22505, fees_cents: 156 });
  assert.equal(mapMovement({ id: 'x', date: '2026-01-02', type: 'BUY', amount: 0 }), null);
  assert.equal(appliedFrom([{ kind: 'contribution', amount_cents: 500 }, { kind: 'withdrawal', amount_cents: 200 }, { kind: 'distribution', amount_cents: 50 }]), 300);
  assert.equal(appliedFrom([{ kind: 'distribution', amount_cents: 50 }]), null);
});

test('the investment row carries class, maturity, amount applied and terms from the Pluggy fields', () => {
  const context = { userId: user, itemId: 'item-1', bankName: 'Banco Fictício', today: '2026-12-21', contributedCents: null };
  const row = mapInvestment(cdb, context);
  assert.deepEqual({ ...row, synced_at: undefined }, {
    user_id: user, source: 'pluggy', external_id: 'inv-cdb', pluggy_item_id: 'item-1', name: 'CDB Banco Fictício 110% CDI', institution: 'Banco Fictício S.A.',
    value_cents: 1_045_033, gross_cents: 1_050_010, contributed_cents: 1_000_000, bank_cost_cents: 1_000_000, as_of: '2026-12-18', asset_class: 'fixed_income', asset_code: null, matures_on: '2028-06-01',
    issued_on: '2026-06-01', pluggy_type: 'FIXED_INCOME', pluggy_subtype: 'CDB', indexer: 'cdi', rate_pct: 110, quantity: null, closed: false, synced_at: undefined,
  });
  assert.equal(mapInvestment(stock, context).asset_code, 'PETR4');
  assert.equal(mapInvestment(fund, context).asset_code, null);
  assert.equal(mapInvestment(stock, { ...context, contributedCents: 250_000 }).contributed_cents, 250_000);
  // Only what the bank itself informs counts as its cost: a sum of movements never does.
  assert.equal(mapInvestment(stock, { ...context, contributedCents: 250_000 }).bank_cost_cents, null);
  assert.equal(mapInvestment(stock, context).as_of, '2026-12-18');
  assert.equal(mapInvestment(sold, context).closed, true);
  // The balance is net and the amount is before taxes; an amount under the balance is not trusted.
  assert.deepEqual([cdb, { ...cdb, amount: null }, { ...cdb, amount: 10_000 }, { ...cdb, balance: null }, sold].map((investment) => {
    const { value_cents, gross_cents } = mapInvestment(investment, context);
    return [value_cents, gross_cents];
  }), [[1_045_033, 1_050_010], [1_045_033, null], [1_045_033, null], [1_050_010, 1_050_010], [0, 0]]);
  assert.equal(mapInvestment({ ...cdb, balance: null, amount: null }, context), null);
  assert.equal(mapInvestment({ ...cdb, balance: -1 }, context), null);
});

test('a sync imports positions and movements; repeating it updates instead of duplicating', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const pluggy = pluggyFake({ investments: [cdb, stock, lci, treasury, reit, fund, sold] });
  const first = await syncInvestments(db, pluggy, user, item);
  assert.deepEqual(first, { status: 'synced', imported: 7 });
  await syncInvestments(db, pluggy, user, item);
  const { investments, investment_movements: movements, pluggy_items: items } = db.tables();
  assert.equal(investments.length, 7);
  assert.equal(movements.length, 5, 'tax rows are skipped and the repeat adds nothing');
  assert.deepEqual(items[0].investments_status, 'synced');
  const byId = Object.fromEntries(investments.map((row) => [row.external_id, row]));
  assert.equal(byId['inv-sold'].closed, true);
  assert.equal(byId['inv-sold'].value_cents, 0);
  assert.equal(byId['inv-petr4'].contributed_cents, 250_200, 'amount applied from the movements: 3000 bought, 498 net sold');
  assert.equal(byId['inv-cdb'].contributed_cents, 1_000_000, 'the reported original amount wins');
  assert.equal(byId['inv-fii'].asset_class, 'fund');
  assert.ok(movements.every((m) => m.source === 'pluggy' && m.user_id === user && investments.some((i) => i.id === m.investment_id)));
  assert.deepEqual(movements.map((m) => m.kind).sort(), ['contribution', 'contribution', 'contribution', 'distribution', 'withdrawal']);
});

test('what was typed by hand stays exactly as it was', async () => {
  const manual = { id: 'manual-1', user_id: user, source: 'manual', external_id: null, name: 'Poupança', value_cents: 100_000, contributed_cents: 90_000, notes: 'minha nota' };
  const db = memoryDb({ pluggy_items: seedItem(), investments: [manual] });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
  const rows = db.tables().investments;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { id: 'manual-1', user_id: user, source: 'manual', external_id: null, name: 'Poupança', value_cents: 100_000, contributed_cents: 90_000, notes: 'minha nota' });
});

test('a note the user wrote on an imported asset survives the next sync, which only updates the Pluggy fields', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const pluggy = pluggyFake({ investments: [cdb] });
  await syncInvestments(db, pluggy, user, item);
  db.tables().investments[0].notes = 'comprei com o bônus';
  await syncInvestments(db, { ...pluggy, investments: async () => [{ ...cdb, balance: 10_600 }] }, user, item);
  const [row] = db.tables().investments;
  assert.equal(row.notes, 'comprei com o bônus');
  assert.equal(row.value_cents, 1_060_000);
});

test('an investment that left Pluggy is taken out of the portfolio, but an empty answer never empties it', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
  await syncInvestments(db, pluggyFake({ investments: [] }), user, item);
  assert.deepEqual(db.tables().investments.map((row) => row.closed), [false, false]);
  await syncInvestments(db, pluggyFake({ investments: [cdb], transactions: { 'inv-petr4': [sell('tx-out', '2026-12-18', 3_480)] } }), user, item);
  const byId = Object.fromEntries(db.tables().investments.map((row) => [row.external_id, row]));
  assert.equal(byId['inv-petr4'].closed, true);
  assert.equal(byId['inv-petr4'].value_cents, 0);
  assert.equal(byId['inv-cdb'].closed, false);
});

const withdrawn = (investment) => ({ ...investment, status: 'TOTAL_WITHDRAWAL', balance: 0, amount: 0, quantity: 0, date: '2026-12-28' });
const today = saoPauloDate(new Date().toISOString());
const state = (db) => Object.fromEntries(db.tables().investments.map((row) => [row.external_id,
  [row.closed, row.value_cents, row.as_of, row.bank_silent_since ?? null]]));

test('withdrawn with no redemption to explain it: the last value stays, marked, until the bank informs again', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
  const silent = pluggyFake({ investments: [withdrawn(cdb), { ...stock, balance: 0, amount: 0 }] });
  await syncInvestments(db, silent, user, item);
  await syncInvestments(db, silent, user, item);
  assert.deepEqual(state(db), {
    'inv-cdb': [false, 1_045_033, '2026-12-18', today],
    'inv-petr4': [false, 350_000, '2026-12-18', today],
  });
  assert.equal(db.tables().investments[0].gross_cents, 1_050_010);
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
  assert.deepEqual(state(db)['inv-cdb'], [false, 1_045_033, '2026-12-18', null]);
});

test('a redemption the bank reports still closes it, read now or saved earlier', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, lci] }), user, item);
  await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb), lci], transactions: { 'inv-cdb': [sell('tx-r', '2026-12-28', 10_300)] } }), user, item);
  assert.deepEqual(state(db)['inv-cdb'].slice(0, 2), [true, 0]);
  // Saved by an earlier sync; this one reads no movements at all.
  db.tables().investment_movements.push({ user_id: user, investment_id: db.tables().investments[1].id, external_id: 'tx-l', occurred_on: '2026-12-17', kind: 'withdrawal', amount_cents: 520_000 });
  await syncInvestments(db, pluggyFake({ investments: [cdb, withdrawn(lci)] }), user, item, { maxMovementReads: 0 });
  assert.deepEqual(state(db)['inv-lci'].slice(0, 2), [true, 0]);
});

test('an old or small withdrawal does not explain it, not even with a balance above zero', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock, lci] }), user, item);
  await syncInvestments(db, pluggyFake({
    investments: [withdrawn(cdb), withdrawn(stock), { ...withdrawn(lci), balance: 5_250 }],
    transactions: {
      'inv-cdb': [sell('tx-old', '2026-06-29', 11_000)],
      'inv-petr4': [sell('tx-part', '2026-12-28', 500)],
      'inv-lci': [sell('tx-lci', '2026-12-28', 1_000)],
    },
  }), user, item);
  assert.deepEqual(Object.values(state(db)).map(([closed, value]) => [closed, value]), [[false, 1_045_033], [false, 350_000], [false, 520_000]]);
});

const at = (balance, date) => ({ ...cdb, balance, amount: balance, date });

test('a partial redemption already inside the balance does not explain a later zero', async () => {
  for (const gone of [false, true]) {
    const db = memoryDb({ pluggy_items: seedItem() });
    await syncInvestments(db, pluggyFake({ investments: [at(6_000, '2026-12-18'), stock] }), user, item);
    const transactions = { 'inv-cdb': [sell('tx-part', '2026-12-20', 5_000)] };
    await syncInvestments(db, pluggyFake({ investments: [at(1_000, '2026-12-22'), stock], transactions }), user, item);
    await syncInvestments(db, pluggyFake({ investments: gone ? [stock] : [withdrawn(cdb), stock], transactions }), user, item);
    assert.deepEqual(state(db)['inv-cdb'].slice(0, 2), [false, 100_000], `gone=${gone}`);
  }
});

test('the same asset under a new id, or one past maturity, is not counted twice or kept forever', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, { ...lci, dueDate: '2026-12-20' }] }), user, item);
  await syncInvestments(db, pluggyFake({ investments: [{ ...cdb, id: 'inv-cdb-novo' }] }), user, item);
  assert.deepEqual(Object.entries(state(db)).map(([id, [closed, value]]) => [id, closed, value]),
    [['inv-cdb', true, 0], ['inv-lci', true, 0], ['inv-cdb-novo', false, 1_045_033]]);
});

test('withdrawals typed by hand have no bank id and all count', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb] }), user, item);
  const [{ id }] = db.tables().investments;
  for (const occurred_on of ['2026-12-19', '2026-12-20']) {
    db.tables().investment_movements.push({ user_id: user, investment_id: id, external_id: null, occurred_on, kind: 'withdrawal', amount_cents: 520_000 });
  }
  await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb)], transactions: {} }), user, item);
  assert.equal(state(db)['inv-cdb'][0], true);
});

test('withdrawn in full while still carrying a balance: the redemption closes it, maturity or a twin do not', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const matured = { ...lci, dueDate: '2026-12-20' };
  await syncInvestments(db, pluggyFake({ investments: [cdb, matured] }), user, item);
  await syncInvestments(db, pluggyFake({
    investments: [{ ...cdb, status: 'TOTAL_WITHDRAWAL' }, { ...matured, status: 'TOTAL_WITHDRAWAL' }],
    transactions: { 'inv-cdb': [sell('tx-r', '2026-12-20', 10_450.33)] },
  }), user, item);
  assert.deepEqual(Object.values(state(db)).map(([closed, value]) => [closed, value]), [[true, 0], [false, 520_000]]);
});

const dayAgo = (n) => new Date(Date.parse(today) - n * 86_400_000).toISOString().slice(0, 10);

test('the partial redemption stays discounted for a position quiet for more than 90 days', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const transactions = { 'inv-cdb': [sell('tx-p', dayAgo(102), 5_000)] };
  await syncInvestments(db, pluggyFake({ investments: [at(1_000, dayAgo(100)), stock] }), user, item);
  const [{ id }] = db.tables().investments;
  db.tables().investment_valuations = [[104, 600_000], [100, 100_000]].map(([n, value_cents]) => ({ user_id: user, investment_id: id, snapshot_on: dayAgo(n), value_cents }));
  await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb), stock], transactions }), user, item);
  assert.deepEqual(state(db)['inv-cdb'].slice(0, 2), [false, 100_000]);
});

test('with the older values cut off a full answer, a withdrawal up to the balance date does not count', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [at(1_000, '2026-12-22'), stock] }), user, item);
  const [{ id }] = db.tables().investments;
  db.tables().investment_valuations = Array.from({ length: 1000 }, () => ({ user_id: user, investment_id: id, snapshot_on: '2026-12-22', value_cents: 100_000 }));
  const transactions = { 'inv-cdb': [sell('tx-p', '2026-12-20', 5_000)] };
  await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb), stock], transactions }), user, item);
  assert.equal(state(db)['inv-cdb'][0], false);
});

test('something alike bought later does not close a quiet position while others are still informed', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
  await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb), stock] }), user, item);
  db.tables().investments[0].bank_silent_since = dayAgo(7);
  await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb), stock, { ...cdb, id: 'inv-cdb-2' }] }), user, item);
  assert.equal(state(db)['inv-cdb'][0], false);
});

test('everything quiet for days and back under new ids (connected again) is not counted twice', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
  await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb), withdrawn(stock)] }), user, item);
  for (const row of db.tables().investments) row.bank_silent_since = dayAgo(7);
  await syncInvestments(db, pluggyFake({ investments: [{ ...cdb, id: 'inv-cdb-2' }, { ...stock, id: 'inv-petr4-2' }] }), user, item);
  assert.deepEqual(Object.values(state(db)).map(([closed, value]) => [closed, value]), [[true, 0], [true, 0], [false, 1_045_033], [false, 350_000]]);
});

test('a new connection takes over what a quiet one stopped informing, and leaves a live one alone', async () => {
  for (const quiet of [true, false]) {
    const db = memoryDb({ pluggy_items: [...seedItem(), { item_id: 'item-2', user_id: user }] });
    await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
    await syncInvestments(db, pluggyFake({ investments: quiet ? [withdrawn(cdb), withdrawn(stock)] : [withdrawn(cdb), stock] }), user, item);
    await syncInvestments(db, pluggyFake({ investments: [{ ...cdb, id: 'inv-cdb-2' }] }), user, { ...item, id: 'item-2' });
    assert.deepEqual(state(db)['inv-cdb'].slice(0, 2), quiet ? [true, 0] : [false, 1_045_033], `quiet=${quiet}`);
    assert.equal(state(db)['inv-petr4'][0], false);
  }
});

test('positions that all come without a balance, on a connection made without investments, ask to connect again', async () => {
  const without = { ...item, products: ['ACCOUNTS', 'TRANSACTIONS'] };
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb] }), user, item);
  assert.equal((await syncInvestments(db, pluggyFake({ investments: [withdrawn(cdb)] }), user, without)).status, 'reconnect');
  assert.equal(db.tables().pluggy_items[0].investments_status, 'reconnect');
  assert.equal((await syncInvestments(db, pluggyFake({ investments: [cdb] }), user, without)).status, 'synced');
});

test('recovered positions sent again as fully withdrawn, with no redemption in the movements, keep the value and ask to connect again', async () => {
  const without = { ...item, products: ['ACCOUNTS', 'TRANSACTIONS'] };
  const all = [{ ...lci, dueDate: '2031-09-01' }, reit, stock, { ...stock, id: 'inv-buys', name: 'Ação Fictícia', code: 'FICT3' }];
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: all }), user, item);
  // As the recovery leaves them: open, with the last value and its date, marked days ago.
  for (const row of db.tables().investments) Object.assign(row, { bank_silent_since: dayAgo(4), quantity: null });
  const before = state(db);
  // No movement at all for three of them; the last one only has recent buys.
  const zeroed = pluggyFake({ investments: all.map(withdrawn), transactions: { 'inv-buys': [buy('tx-b1', dayAgo(20), 100), buy('tx-b2', dayAgo(10), 100)] } });
  for (let run = 0; run < 2; run++) {
    assert.equal((await syncInvestments(db, zeroed, user, without)).status, 'reconnect');
    assert.deepEqual(state(db), before);
  }
  // Past maturity the money is back: it leaves.
  db.tables().investments[0].matures_on = today;
  await syncInvestments(db, zeroed, user, without);
  assert.deepEqual(state(db)['inv-lci'].slice(0, 2), [true, 0]);
});

test('a position the owner confirmed as redeemed does not come back empty', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb] }), user, item);
  Object.assign(db.tables().investments[0], { closed: true, value_cents: 0 });
  await syncInvestments(db, pluggyFake({ investments: [at(0, '2026-12-28')] }), user, item);
  assert.equal(state(db)['inv-cdb'][0], true);
  await syncInvestments(db, pluggyFake({ investments: [cdb] }), user, item);
  assert.deepEqual(state(db)['inv-cdb'].slice(0, 2), [false, 1_045_033], 'the bank informing a balance again reopens it');
});

test('many positions vanishing at once stay, marked', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock, lci, treasury, reit, fund] }), user, item);
  const before = state(db);
  await syncInvestments(db, pluggyFake({ investments: [cdb], transactions: {} }), user, item);
  const after = state(db);
  for (const id of ['inv-petr4', 'inv-lci', 'inv-tesouro', 'inv-fii', 'inv-fund']) {
    assert.deepEqual(after[id], [...before[id].slice(0, 3), today], id);
  }
});

test('a connection that is updating or failing never closes positions: its list may be partial', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  await syncInvestments(db, pluggyFake({ investments: [cdb, stock] }), user, item);
  for (const unhealthy of [{ status: 'UPDATING' }, { status: 'LOGIN_ERROR' }, { status: 'OUTDATED' }, { executionStatus: 'PARTIAL_SUCCESS' }, { status: undefined }]) {
    await syncInvestments(db, pluggyFake({ investments: [cdb] }), user, { ...item, ...unhealthy });
    assert.deepEqual(db.tables().investments.map((row) => [row.external_id, row.closed, row.value_cents > 0]), [['inv-cdb', false, true], ['inv-petr4', false, true]], JSON.stringify(unhealthy));
  }
  await syncInvestments(db, pluggyFake({ investments: [cdb] }), user, { ...item, executionStatus: 'SUCCESS' });
  const petr4 = db.tables().investments.find((row) => row.external_id === 'inv-petr4');
  assert.deepEqual([petr4.closed, petr4.value_cents, petr4.bank_silent_since], [false, 350_000, saoPauloDate(new Date().toISOString())], 'a healthy sync marks it');
});

test('a repeated id and a record outside the table checks do not take the whole batch down', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const huge = { ...stock, id: 'inv-huge', name: 'Fora da faixa', balance: 5e12, amount: 5e12 };
  const absurdRate = { ...lci, id: 'inv-rate', name: 'Taxa absurda', fixedAnnualRate: 25_000 };
  const longId = { ...stock, id: 'x'.repeat(101), name: 'Id enorme' };
  const transactions = {
    'inv-cdb': [buy('tx-1', '2026-06-01', 6_000), buy('tx-1', '2026-06-01', 6_000), buy('tx-big', '2026-06-02', 200_000_000), buy('x'.repeat(101), '2026-06-03', 10)],
  };
  const result = await syncInvestments(db, pluggyFake({ investments: [cdb, stock, cdb, { ...stock, balance: 3_600 }, huge, absurdRate, longId], transactions }), user, item);
  assert.deepEqual(result, { status: 'synced', imported: 3 });
  const byId = Object.fromEntries(db.tables().investments.map((row) => [row.external_id, row]));
  assert.deepEqual(Object.keys(byId).sort(), ['inv-cdb', 'inv-petr4', 'inv-rate']);
  assert.equal(byId['inv-petr4'].value_cents, 360_000, 'the last copy of a repeated id wins');
  assert.deepEqual([byId['inv-rate'].indexer, byId['inv-rate'].rate_pct], [null, null], 'an absurd rate is left out, the asset is kept');
  assert.deepEqual(db.tables().investment_movements.map((row) => row.external_id), ['tx-1']);
});

test('movements are read for a few investments per run, new ones first and then the longest unread', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const many = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ ...stock, id: `inv-${id}`, name: `Ação ${id}` }));
  const pluggy = pluggyFake({ investments: many, transactions: Object.fromEntries(many.map(({ id }) => [id, [buy(`t-${id}`, '2026-03-02', 100)]])) });
  await syncInvestments(db, pluggy, user, item, { maxMovementReads: 2 });
  assert.equal(pluggy.calls.transactions.length, 2);
  await syncInvestments(db, pluggy, user, item, { maxMovementReads: 2 });
  await syncInvestments(db, pluggy, user, item, { maxMovementReads: 2 });
  assert.deepEqual(new Set(pluggy.calls.transactions), new Set(many.map(({ id }) => id)), 'every investment is read within a few syncs');
  assert.equal(db.tables().investment_movements.length, 5);
});

test('a connection made without the investments product is flagged for one reconnect, a bank with none is not', async () => {
  const without = { ...item, products: ['ACCOUNTS', 'TRANSACTIONS'] };
  let db = memoryDb({ pluggy_items: seedItem() });
  assert.deepEqual(await syncInvestments(db, pluggyFake({ investments: [], connectorProducts: ['ACCOUNTS', 'INVESTMENTS'] }), user, without), { status: 'reconnect', imported: 0 });
  assert.equal(db.tables().pluggy_items[0].investments_status, 'reconnect');
  db = memoryDb({ pluggy_items: seedItem() });
  assert.equal((await syncInvestments(db, pluggyFake({ investments: [], connectorProducts: ['ACCOUNTS'] }), user, without)).status, 'none');
  db = memoryDb({ pluggy_items: seedItem() });
  const pluggy = pluggyFake({ investments: [] });
  assert.equal((await syncInvestments(db, pluggy, user, item)).status, 'none');
  assert.equal(pluggy.calls.connector, 0);
  assert.equal((await syncInvestments(db, pluggyFake({ investments: [], connectorProducts: ['ACCOUNTS'], failInvestments: new PluggyError(404, 'sem produto') }), user, without)).status, 'none');
  assert.equal((await syncInvestments(memoryDb({ pluggy_items: seedItem() }), pluggyFake({ investments: [], failInvestments: new PluggyError(404, 'sem produto') }), user, without)).status, 'reconnect');
});

test('a Pluggy failure is reported as an error, marks the connection and does not throw, so the transactions sync is not affected', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const result = await syncInvestments(db, pluggyFake({ failInvestments: new PluggyError(500, 'fora do ar') }), user, item);
  assert.deepEqual(result, { status: 'error', imported: 0, error: 'fora do ar' });
  assert.deepEqual(db.tables().investments, []);
  assert.equal(db.tables().pluggy_items[0].investments_status, 'error');
});

const now = new Date('2026-12-21T12:00:00Z');
const json = (body) => new Response(JSON.stringify(body), { status: 200 });

test('rates: the first run loads CDI, Selic and IPCA since 2021, later runs only the last days, and a fresh table costs one query', async () => {
  const db = memoryDb();
  const urls = [];
  const fetcher = async (url) => {
    urls.push(String(url));
    if (url.includes('sgs.433')) return json([{ data: '01/11/2026', valor: '0.36' }]);
    return json([{ data: '18/12/2026', valor: '0.050788' }, { data: '21/12/2026', valor: '0.050788' }]);
  };
  assert.equal(await refreshMarketRates(db, fetcher, now), 5);
  assert.ok(urls[0].includes('dataInicial=01/01/2021') && urls[0].includes('dataFinal=21/12/2026'));
  assert.deepEqual(db.tables().market_rates.map((r) => `${r.series} ${r.ref_date} ${r.value}`).sort(), [
    'cdi 2026-12-18 0.050788', 'cdi 2026-12-21 0.050788', 'ipca 2026-11-01 0.36', 'selic 2026-12-18 0.050788', 'selic 2026-12-21 0.050788']);
  assert.equal(await refreshMarketRates(db, fetcher, new Date(now.getTime() + 3_600_000)), 0);
  assert.equal(urls.length, 3);
  assert.equal(await refreshMarketRates(db, fetcher, new Date(now.getTime() + 8 * 3_600_000)), 5);
  assert.ok(urls[3].includes('dataInicial=01/12/2026'));
  assert.equal(db.tables().market_rates.length, 5, 'same keys, updated in place');
});

test('rates: one series failing does not lose the others', async () => {
  const db = memoryDb();
  const fetcher = async (url) => (url.includes('sgs.11/') ? new Response('erro', { status: 503 }) : json([{ data: '18/12/2026', valor: '0.05' }]));
  assert.equal(await refreshMarketRates(db, fetcher, now), 2);
  assert.deepEqual([...new Set(db.tables().market_rates.map((r) => r.series))].sort(), ['cdi', 'ipca']);
});

test('rates: a series that failed on the first load gets its whole history on a later run, the others only the last days', async () => {
  const db = memoryDb();
  const urls = [];
  let selicDown = true;
  const fetcher = async (url) => {
    urls.push(String(url));
    if (url.includes('sgs.11/') && selicDown) return new Response('erro', { status: 503 });
    return json([{ data: '18/12/2026', valor: '0.05' }]);
  };
  assert.equal(await refreshMarketRates(db, fetcher, now), 2);
  selicDown = false;
  urls.length = 0;
  assert.equal(await refreshMarketRates(db, fetcher, new Date(now.getTime() + 8 * 3_600_000)), 3);
  const since = (code) => urls.find((url) => url.includes(`sgs.${code}`)).match(/dataInicial=([\d/]+)/)[1];
  assert.deepEqual([since('11'), since('12'), since('433')], ['01/01/2021', '01/12/2026', '01/12/2026']);
  assert.deepEqual([...new Set(db.tables().market_rates.map((r) => r.series))].sort(), ['cdi', 'ipca', 'selic']);
});

test('the Treasury prices are read from the start of the big file and the stream is cut', async () => {
  const header = 'Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n';
  const line = (date) => `Tesouro IPCA+;15/05/2035;${date};7,42;7,54;2640,67;2613,47;2613,47\n`;
  let cancelled = false;
  let produced = 0;
  const body = new ReadableStream({
    pull(controller) {
      produced++;
      controller.enqueue(new TextEncoder().encode(produced === 1 ? header + line('18/12/2026') + line('17/12/2026') : line('16/12/2026').repeat(900)));
    },
    cancel() { cancelled = true; },
  });
  const db = memoryDb();
  const stored = await refreshTreasuryPrices(db, async () => new Response(body, { status: 200 }), now);
  assert.ok(cancelled, 'the 15 MB file is not downloaded whole');
  assert.ok(produced < 5);
  assert.equal(stored > 2, true);
  assert.deepEqual(db.tables().treasury_prices.find((row) => row.ref_date === '2026-12-18'),
    { id: db.tables().treasury_prices[0].id, bond: 'Tesouro IPCA+', matures_on: '2035-05-15', ref_date: '2026-12-18', buy_pu: 2640.67, sell_pu: 2613.47, sell_rate: 7.54, fetched_at: now.toISOString() });
  assert.equal(await refreshTreasuryPrices(db, async () => { throw new Error('fresh: no fetch'); }, now), 0);
});

test('cron: sem Pluggy configurada o mercado ainda atualiza, só nas horas ímpares e dentro do limite de chamadas externas', async () => {
  const withoutPluggy = { SUPABASE_URL: 'https://projeto.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role' };
  assert.deepEqual(
    Array.from({ length: 24 }, (_, hour) => hour).filter((hour) => marketRefreshDue(hour, withoutPluggy)),
    [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23],
    'odd São Paulo hours only; even hours stay with the bank sync',
  );
  assert.equal(marketRefreshDue(3, {}), false, 'no database, nothing to refresh');
  assert.equal(marketRefreshDue(3, { SUPABASE_URL: 'https://projeto.supabase.co' }), false);
  assert.equal(marketRefreshDue(3, { ...withoutPluggy, PLUGGY_CLIENT_ID: 'id', PLUGGY_CLIENT_SECRET: 'segredo' }), true, 'with Pluggy it is the same rule');

  const header = 'Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n';
  const csv = header + 'Tesouro IPCA+;15/05/2035;18/12/2026;7,42;7,54;2640,67;2613,47;2613,47\n';
  let external = 0;
  const fetcher = async (url) => {
    external++;
    return String(url).includes('bcdata.sgs') ? json([{ data: '18/12/2026', valor: '0.050788' }]) : new Response(csv, { status: 200 });
  };
  const db = memoryDb();
  await refreshMarketData(db, fetcher, now);
  assert.deepEqual([...new Set(db.tables().market_rates.map((row) => row.series))].sort(), ['cdi', 'ipca', 'selic']);
  assert.equal(db.tables().treasury_prices.length, 1);
  assert.ok(external > 0 && external <= 14, `the first load stays within the 14 external calls (used ${external})`);
});

const logOf = (db) => Object.fromEntries(db.tables().market_refresh_log.map((row) => [row.source, row]));

test('refresh log: a BCB or Treasury failure leaves its real status and URL in market_refresh_log', async () => {
  const db = memoryDb();
  const fetcher = async (url) => (String(url).includes('bcdata.sgs') ? new Response('nope', { status: 403 }) : new Response('nope', { status: 503 }));
  await refreshMarketData(db, fetcher, now);
  const log = logOf(db);
  assert.equal(log.market_rates.ok, false);
  assert.equal(log.market_rates.rows, 0);
  assert.match(log.market_rates.detail, /cdi: Error: BCB 403 \(GET https:\/\/api\.bcb\.gov\.br\/dados\/serie\/bcdata\.sgs\.12\/dados/);
  assert.match(log.market_rates.detail, /selic: .*BCB 403/);
  assert.equal(log.treasury_prices.ok, false);
  assert.match(log.treasury_prices.detail, /Tesouro 503 \(GET https:\/\//);
  assert.equal(log.market_rates.attempted_at, now.toISOString());
});

test('refresh log: a network error (fetch throws) is recorded with its message and URL, and a good run says ok with the rows', async () => {
  const db = memoryDb();
  await refreshMarketData(db, async () => { throw new TypeError('fetch failed'); }, now);
  assert.match(logOf(db).market_rates.detail, /TypeError: fetch failed \(GET https:\/\/api\.bcb\.gov\.br/);
  assert.match(logOf(db).treasury_prices.detail, /TypeError: fetch failed \(GET https:\/\//);

  const good = memoryDb();
  const header = 'Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n';
  const csv = header + 'Tesouro IPCA+;15/05/2035;18/12/2026;7,42;7,54;2640,67;2613,47;2613,47\n';
  const fetcher = async (url) => (String(url).includes('bcdata.sgs') ? json([{ data: '18/12/2026', valor: '0.05' }]) : new Response(csv, { status: 200 }));
  await refreshMarketData(good, fetcher, now);
  assert.deepEqual([logOf(good).market_rates.ok, logOf(good).market_rates.rows, logOf(good).market_rates.detail], [true, 3, 'ok']);
  assert.deepEqual([logOf(good).treasury_prices.ok, logOf(good).treasury_prices.rows], [true, 1]);
  await refreshMarketData(good, fetcher, new Date(now.getTime() + 3_600_000));
  assert.match(logOf(good).market_rates.detail, /^fresh/, 'a run that finds fresh data is also recorded: the cron did reach the refresh');
  assert.equal(logOf(good).market_rates.attempted_at, new Date(now.getTime() + 3_600_000).toISOString());
});

test('refresh log: if the log table is missing the refresh still works', async () => {
  const db = memoryDb();
  const base = db.from;
  const broken = { ...db, from: (table) => {
    if (table !== 'market_refresh_log') return base(table);
    const chain = { upsert: () => chain, then: (resolve) => resolve({ data: null, error: { message: 'relation does not exist' } }) };
    return chain;
  } };
  const fetcher = async (url) => (String(url).includes('bcdata.sgs') ? json([{ data: '18/12/2026', valor: '0.05' }]) : new Response('x', { status: 500 }));
  await refreshMarketData(broken, fetcher, now);
  assert.equal(db.tables().market_rates.length, 3);
});

test('rates: the BCB 404 "Value(s) not found" of a window without a new value is not an error (the monthly IPCA)', async () => {
  const db = memoryDb();
  const fetcher = async (url) => (url.includes('sgs.433')
    ? new Response('{"erro":{"statusCode":404,"detail":"SGSNegocioException: Value(s) not found"}}', { status: 404 })
    : json([{ data: '18/12/2026', valor: '0.05' }]));
  assert.equal(await refreshMarketRates(db, fetcher, now), 2);
  await refreshMarketData(memoryDb(), fetcher, now);
  const clean = memoryDb();
  await refreshMarketData(clean, fetcher, now);
  assert.equal(clean.tables().market_refresh_log.find((row) => row.source === 'market_rates').ok, true);
  const other = memoryDb();
  await refreshMarketData(other, async () => new Response('not here', { status: 404 }), now);
  assert.equal(other.tables().market_refresh_log.find((row) => row.source === 'market_rates').ok, false, 'a 404 without the BCB message stays an error');
});

// Connecting the bank again: the same assets can come back under new ids, and must not count twice.
const unit = { ...reit, quantity: 10 };
const portfolio = [cdb, lci, treasury, stock, unit, fund];
const renamed = (list) => list.map((investment) => ({ ...investment, id: `${investment.id}-2` }));
const total = (db) => db.tables().investments.reduce((sum, row) => sum + (row.closed ? 0 : row.value_cents), 0);
const open = (db) => db.tables().investments.filter((row) => !row.closed).map((row) => row.external_id).sort();
const connections = (status = 'UPDATED') => [{ item_id: 'item-1', user_id: user, status }, { item_id: 'item-2', user_id: user, status: 'UPDATED' }];
const partial = [{ executionStatus: 'PARTIAL_SUCCESS' }, { status: 'UPDATING' }];
const sync = (db, investments, over = {}) => syncInvestments(db, pluggyFake({ investments, transactions: {} }), user, { ...item, ...over });
/** The bank stopped informing everything some days ago: the positions keep their last value, marked. */
async function quietPortfolio(list = portfolio, days = 4) {
  const db = memoryDb({ pluggy_items: connections() });
  await sync(db, list);
  await sync(db, list.map(withdrawn));
  for (const row of db.tables().investments) row.bank_silent_since = dayAgo(days);
  return db;
}
const sorted = (list) => list.map((investment) => investment.id).sort();

test('connected again, first sync halfway: nothing counts twice and the held ones come in with the first complete sync', async () => {
  for (const unhealthy of partial) {
    const db = await quietPortfolio();
    const before = total(db);
    const first = await sync(db, renamed(portfolio).slice(0, 3), unhealthy);
    assert.equal(total(db), before, JSON.stringify(unhealthy));
    assert.equal(first.held, 3);
    const second = await sync(db, renamed(portfolio));
    assert.equal(total(db), before);
    assert.equal(second.held, undefined);
    assert.deepEqual(open(db), sorted(renamed(portfolio)));
  }
});

test('connected again from positions still informed, first sync halfway: not counted twice either', async () => {
  const db = memoryDb({ pluggy_items: connections() });
  await sync(db, portfolio);
  const before = total(db);
  await sync(db, renamed(portfolio), partial[0]);
  assert.equal(total(db), before);
  await sync(db, renamed(portfolio));
  assert.equal(total(db), before);
  assert.deepEqual(open(db), sorted(renamed(portfolio)));
});

test('connected again, some ids kept and some new: the certain replacements swap, the doubtful ones are held', async () => {
  const db = await quietPortfolio();
  const before = total(db);
  const result = await sync(db, [lci, ...renamed([cdb, treasury, stock, unit, fund])]);
  assert.equal(total(db), before);
  // Same ticker and quantity, or same issue date: certain. Without either, the old one stays and the new one waits.
  assert.deepEqual(open(db), ['inv-cdb-2', 'inv-fii-2', 'inv-fund', 'inv-lci', 'inv-petr4-2', 'inv-tesouro']);
  assert.equal(result.held, 2);
});

test('new ids next to old ones listed with nothing: held, nothing closed by likeness', async () => {
  const db = await quietPortfolio();
  const before = total(db);
  const rest = portfolio.filter((investment) => investment.id !== 'inv-lci');
  const result = await sync(db, [lci, ...rest.map(withdrawn), ...renamed(rest)]);
  assert.equal(total(db), before);
  assert.deepEqual(open(db), sorted(portfolio));
  assert.equal(result.held, 5);
});

test('connected again with other prices: shares and real estate funds pair by quantity', async () => {
  const db = await quietPortfolio([stock, unit]);
  await sync(db, renamed([{ ...stock, balance: 4_550, amount: 4_550 }, { ...unit, balance: 800, amount: 800 }]));
  assert.equal(total(db), 535_000);
  assert.deepEqual(open(db), ['inv-fii-2', 'inv-petr4-2']);
});

test('a price or quantity too different to be sure: the old one stays and the new one is held, never both', async () => {
  const db = await quietPortfolio([cdb, stock]);
  const before = total(db);
  const result = await sync(db, renamed([{ ...cdb, balance: 13_000, amount: 13_000 }, { ...stock, quantity: 150, balance: 5_250, amount: 5_250 }]));
  assert.equal(total(db), before);
  assert.deepEqual(open(db), ['inv-cdb', 'inv-petr4']);
  assert.equal(result.held, 2);
});

test('another connection while the old one still informs one position: nothing counts twice, nothing closes', async () => {
  const db = memoryDb({ pluggy_items: connections() });
  await sync(db, portfolio);
  await sync(db, [fund, ...portfolio.filter((investment) => investment !== fund).map(withdrawn)]);
  const before = total(db);
  const result = await sync(db, renamed(portfolio), { id: 'item-2' });
  assert.equal(total(db), before);
  assert.deepEqual(open(db), sorted(portfolio));
  assert.equal(result.held, 6);
  // The owner disconnects the old one (its positions go with it): the new connection's come in.
  db.tables().investments = db.tables().investments.filter((row) => row.pluggy_item_id !== 'item-1');
  await sync(db, renamed(portfolio), { id: 'item-2' });
  assert.deepEqual(open(db), sorted(renamed(portfolio)));
  assert.equal(total(db), before);
});

test('another connection while the old one asks to be connected again, with nothing marked yet: not counted twice', async () => {
  for (const status of ['LOGIN_ERROR', 'OUTDATED', 'WAITING_USER_INPUT', 'ERROR']) {
    const db = memoryDb({ pluggy_items: connections(status) });
    await sync(db, portfolio);
    const before = total(db);
    await sync(db, renamed(portfolio), { id: 'item-2' });
    assert.equal(total(db), before, status);
  }
});

test('the same assets in a second healthy connection, or at another institution, are other money and count', async () => {
  const healthy = memoryDb({ pluggy_items: connections() });
  await sync(healthy, [cdb, stock]);
  await sync(healthy, renamed([cdb, stock]), { id: 'item-2' });
  assert.equal(total(healthy), 2 * (1_045_033 + 350_000));

  const elsewhere = await quietPortfolio([stock]);
  await sync(elsewhere, [{ ...stock, id: 'inv-petr4-other', institution: { name: 'Corretora Fictícia' } }], { id: 'item-2' });
  assert.equal(total(elsewhere), 700_000);
});

const twins = [{ ...cdb, id: 'inv-twin-a' }, { ...cdb, id: 'inv-twin-b' }];

test('two applications alike in everything both count, and both pair when they come back under new ids', async () => {
  const db = await quietPortfolio(twins);
  assert.equal(total(db), 2 * 1_045_033);
  await sync(db, renamed(twins));
  assert.equal(total(db), 2 * 1_045_033);
  assert.deepEqual(open(db), sorted(renamed(twins)));
});

test('two quiet applications alike and a single new one: which is which is unknown, so neither closes', async () => {
  const db = await quietPortfolio(twins, 0);
  const result = await sync(db, [{ ...cdb, id: 'inv-twin-new' }]);
  assert.deepEqual(open(db), ['inv-twin-a', 'inv-twin-b']);
  assert.equal(total(db), 2 * 1_045_033);
  assert.equal(result.held, 1);
});

test('a really new purchase of the same asset counts and does not close the quiet one', async () => {
  const bought = { ...cdb, id: 'inv-cdb-bought', issueDate: '2026-12-28' };
  for (const list of [[stock, bought], [withdrawn(cdb), stock, bought]]) {
    const db = memoryDb({ pluggy_items: connections() });
    await sync(db, [cdb, stock]);
    await sync(db, list);
    assert.deepEqual(open(db), ['inv-cdb', 'inv-cdb-bought', 'inv-petr4']);
    assert.equal(total(db), 2 * 1_045_033 + 350_000);
  }
});

test('two lookalikes of a quiet position with no date to tell them apart both wait: any of them may be it', async () => {
  const db = await quietPortfolio([fund, stock]);
  const result = await sync(db, [stock, withdrawn(fund), { ...fund, id: 'inv-fund-2' }, { ...fund, id: 'inv-fund-3', balance: 500, amount: 500 }]);
  assert.deepEqual(open(db), ['inv-fund', 'inv-petr4']);
  assert.equal(result.held, 2);
});

test('a connection that never completes: the held ones are reported every time and the old ones get marked', async () => {
  const db = memoryDb({ pluggy_items: connections() });
  await sync(db, [cdb, stock]);
  const before = total(db);
  for (let run = 0; run < 3; run++) {
    const result = await sync(db, renamed([cdb, stock]), partial[0]);
    assert.deepEqual([result.status, result.imported, result.held], ['synced', 0, 2]);
  }
  assert.equal(total(db), before);
  assert.deepEqual(db.tables().investments.map((row) => [row.closed, row.bank_silent_since]), [[false, today], [false, today]]);
  // Confirming the old one as redeemed is the way out: the new one comes in on the next sync.
  Object.assign(db.tables().investments[0], { closed: true, value_cents: 0, bank_silent_since: null });
  await sync(db, renamed([cdb, stock]), partial[0]);
  assert.deepEqual(open(db), ['inv-cdb-2', 'inv-petr4']);
});

test('held positions do not take the movement reads from the others', async () => {
  const db = await quietPortfolio([stock, unit]);
  const pluggy = pluggyFake({ investments: [cdb, lci, ...renamed([stock, unit])], transactions: {} });
  for (let run = 0; run < 2; run++) {
    await syncInvestments(db, pluggy, user, { ...item, ...partial[0] }, { maxMovementReads: 2 });
  }
  assert.deepEqual(pluggy.calls.transactions, ['inv-cdb', 'inv-lci', 'inv-cdb', 'inv-lci']);
});

test('the same ids under another connection move there: the total is right from the first sync', async () => {
  const mixed = [cdb, lci, ...renamed([treasury, stock, unit, fund])];
  for (const [list, days] of [[portfolio, 4], [mixed, 4], [portfolio, 0]]) {
    const db = await quietPortfolio(portfolio, days);
    const before = total(db);
    const first = await sync(db, list, { id: 'item-2' });
    assert.equal(total(db), before);
    assert.equal(first.held, undefined);
    assert.deepEqual(open(db), sorted(list));
    await sync(db, list, { id: 'item-2' });
    assert.equal(total(db), before);
    // A position that only moved was never closed: its history has no zero.
    const moved = db.tables().investments.filter((row) => !row.external_id.endsWith('-2') && !row.closed).map((row) => row.id);
    assert.deepEqual(db.tables().investment_valuations.filter((entry) => moved.includes(entry.investment_id) && entry.value_cents === 0), []);
  }
});

test('the same ids under another connection are the same rows, not held, while the old one asks to be connected again', async () => {
  const db = memoryDb({ pluggy_items: connections('LOGIN_ERROR') });
  await sync(db, portfolio);
  const before = total(db);
  const result = await sync(db, portfolio, { id: 'item-2' });
  assert.equal(result.held, undefined);
  assert.equal(total(db), before);
  assert.ok(db.tables().investments.every((row) => row.pluggy_item_id === 'item-2' && !row.closed));
});

test('a failure while the old positions are closed never leaves old and new both counted', async () => {
  const db = await quietPortfolio([stock, unit]);
  const before = total(db);
  const failing = { ...db, from: (table) => {
    const chain = db.from(table);
    const update = chain.update;
    chain.update = (payload) => {
      if (table !== 'investments' || !payload.closed) return update(payload);
      const refused = { eq: () => refused, in: () => refused, then: (resolve) => resolve({ data: null, error: { message: 'sem conexão' } }) };
      return refused;
    };
    return chain;
  } };
  assert.equal((await sync(failing, renamed([stock, unit]))).status, 'error');
  assert.equal(total(db), before);
  await sync(db, renamed([stock, unit]));
  assert.equal(total(db), before);
});

test('same ids on a new connection while the old one still sends them with nothing: the new one keeps them', async () => {
  const empty = [withdrawn, (investment) => ({ ...investment, balance: 0, amount: 0 })];
  for (const nothing of empty) {
    const db = await quietPortfolio();
    const before = total(db);
    for (let run = 0; run < 2; run++) {
      await sync(db, portfolio, { id: 'item-2' });
      assert.equal(total(db), before);
      await sync(db, portfolio.map(nothing));
      assert.equal(total(db), before);
    }
    assert.ok(db.tables().investments.every((row) => row.pluggy_item_id === 'item-2' && !row.closed));
    assert.deepEqual(db.tables().investment_valuations.filter((entry) => entry.value_cents === 0), []);
  }
});

test('ids the old connection only repeats with nothing take no movement reads from its own positions', async () => {
  const db = await quietPortfolio([cdb, stock]);
  await sync(db, [cdb, stock], { id: 'item-2' });
  const pluggy = pluggyFake({ investments: [withdrawn(cdb), withdrawn(stock), lci], transactions: {} });
  for (let run = 0; run < 2; run++) await syncInvestments(db, pluggy, user, item, { maxMovementReads: 1 });
  assert.deepEqual(pluggy.calls.transactions, ['inv-lci', 'inv-lci']);
});

test('the units, prices and fees of each operation are saved, and the bank cost never outlives the quantity it was for', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const transactions = { 'inv-petr4': [{ id: 'op-1', date: '2026-03-02', type: 'BUY', quantity: 100, value: 30, amount: 3000, expenses: { brokerageFee: 2 } }] };
  const investments = [{ ...stock, amountOriginal: 3002 }];
  await syncInvestments(db, pluggyFake({ investments, transactions }), user, item);
  const [movement] = db.tables().investment_movements;
  assert.deepEqual([movement.pluggy_type, movement.quantity, movement.unit_price, movement.gross_cents, movement.fees_cents], ['BUY', 100, 30, 300000, 200]);
  assert.equal(db.tables().investments[0].bank_cost_cents, 300200);
  // A balance the bank stops informing keeps the last one, with the cost that came with it.
  await syncInvestments(db, pluggyFake({ investments: [{ ...stock, amountOriginal: null, balance: 0, amount: 0 }], transactions }), user, item);
  assert.equal(db.tables().investments[0].bank_cost_cents, 300200);
  // Another quantity without a cost drops the old one.
  await syncInvestments(db, pluggyFake({ investments: [{ ...stock, quantity: stock.quantity + 1, amountOriginal: null }], transactions }), user, item);
  assert.equal(db.tables().investments[0].bank_cost_cents, null);
});

test('a zeroed quantity or cost arriving later does not erase what was known', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const sync = (sent) => syncInvestments(db, pluggyFake({ investments: [{ ...stock, ...sent }], transactions: {} }), user, item);
  const known = () => { const [row] = db.tables().investments; return [Number(row.value_cents), row.quantity, row.bank_cost_cents, row.contributed_cents]; };
  await sync({ quantity: 100, amountOriginal: 3000 });
  const [value] = known();
  assert.ok(value > 0);

  // What Pluggy sends today: quantity and balance zero. The position is held with everything it had.
  await sync({ quantity: 0, balance: 0, amount: 0, amountOriginal: 0 });
  assert.deepEqual(known(), [value, 100, 300000, 300000]);
  assert.ok(db.tables().investments[0].bank_silent_since);

  // A balance again, still with quantity and cost zeroed.
  await sync({ quantity: 0, amountOriginal: 0 });
  assert.deepEqual(known(), [value, 100, 300000, 300000]);

  // Another quantity without a cost: the old cost was for the old quantity and would be a wrong average.
  await sync({ quantity: 130, amountOriginal: 0 });
  assert.deepEqual(known().slice(1, 3), [130, null]);
});

const bought = (quantity) => ({ id: 'op-buy', date: '2026-03-02', type: 'BUY', quantity, value: 30, amount: quantity * 30 });
const stockRow = (db) => { const [row] = db.tables().investments; return [row.quantity, row.bank_cost_cents, row.contributed_cents]; };

test('1: a partial sale that arrives with zeroed quantity and cost does not keep the old ones', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const transactions = { 'inv-petr4': [bought(100)] };
  await syncInvestments(db, pluggyFake({ investments: [{ ...stock, amountOriginal: 3000 }], transactions }), user, item);
  await syncInvestments(db, pluggyFake({ investments: [{ ...stock, quantity: 0, amountOriginal: 0, balance: 1400, amount: 1400 }], transactions }), user, item);
  assert.deepEqual(stockRow(db).slice(0, 2), [null, null]);
  assert.equal(db.tables().investments[0].value_cents, 140000);
});

test('2: a position sold out keeps no quantity, no cost and nothing applied, also on the next syncs', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const sold = { id: 'op-sell', date: '2026-12-18', type: 'SELL', quantity: 100, value: 35, amount: 3500 };
  await syncInvestments(db, pluggyFake({ investments: [{ ...stock, amountOriginal: 3000 }], transactions: { 'inv-petr4': [bought(100)] } }), user, item);
  const after = pluggyFake({ investments: [{ ...stock, quantity: 0, amountOriginal: 3000, balance: 0, amount: 0 }], transactions: { 'inv-petr4': [bought(100), sold] } });
  for (let run = 0; run < 2; run++) {
    await syncInvestments(db, after, user, item);
    assert.deepEqual(stockRow(db), [null, null, 0], `sync ${run + 1}`);
    assert.equal(db.tables().investments[0].value_cents, 0);
    assert.equal(db.tables().investments[0].bank_silent_since, null);
  }
});

test('3: an operation with units and no value marks the history as holed, for good', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const transfer = { id: 'op-out', date: '2026-04-02', type: 'TRANSFER', movementType: 'DEBIT', quantity: 50, amount: 0 };
  await syncInvestments(db, pluggyFake({ investments: [stock], transactions: { 'inv-petr4': [bought(150), transfer] } }), user, item);
  assert.equal(db.tables().investments[0].history_gap, true);
  await syncInvestments(db, pluggyFake({ investments: [stock], transactions: { 'inv-petr4': [bought(150)] } }), user, item);
  assert.equal(db.tables().investments[0].history_gap, true);
  assert.deepEqual([leavesGap(transfer), leavesGap(bought(1)), leavesGap({ id: 'x', date: '2026-04-02', type: 'INTEREST', quantity: 5, amount: 0 })], [true, false, false]);
});

test('N2: a bad reread of an operation already saved in full does not hole the history', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  const sync = (transactions) => syncInvestments(db, pluggyFake({ investments: [stock], transactions: { 'inv-petr4': transactions } }), user, item);
  await sync([bought(100)]);
  await sync([{ ...bought(100), value: null, amount: 0 }]);
  assert.equal(db.tables().investments[0].history_gap, null);
  assert.equal(db.tables().investment_movements[0].amount_cents, 300000);
  // One never saved still does.
  await sync([{ ...bought(100), value: null, amount: 0 }, { ...bought(5), id: 'op-new', amount: 0 }]);
  assert.equal(db.tables().investments[0].history_gap, true);
});

test('N2: once holed, the saved operations are not looked up again', async () => {
  const db = memoryDb({ pluggy_items: seedItem() });
  let lookups = 0;
  const counting = { ...db, from: (table) => {
    const query = db.from(table);
    if (table !== 'investment_movements') return query;
    const select = query.select.bind(query);
    query.select = (columns) => { if (columns === 'external_id, quantity') lookups++; return select(columns); };
    return query;
  } };
  const sync = () => syncInvestments(counting, pluggyFake({ investments: [stock], transactions: { 'inv-petr4': [{ ...bought(5), amount: 0, value: null }] } }), user, item);
  await sync();
  await sync();
  await sync();
  assert.equal(db.tables().investments[0].history_gap, true);
  assert.equal(lookups, 1);
});

// D1: outside shares and ETFs a cost only holds for the reading that brought it.
const fixedCases = [['CDB sem quantidade', cdb], ['CDB com quantidade 1', { ...cdb, quantity: 1 }],
  ['fundo sem quantidade', fund], ['fundo com quantidade 1', { ...fund, quantity: 1 }]];
/** One sync per reading; answers the saved row and the gain the sheet shows (cents, undefined with no result). */
function readings(asset) {
  const db = memoryDb({ pluggy_items: seedItem() });
  const applications = [buy('op-0', '2026-06-01', 50_000)];
  return async (cost, balance, added) => {
    if (added) applications.push(buy(`op-${applications.length}`, '2026-12-17', added));
    await syncInvestments(db, pluggyFake({ investments: [{ ...asset, amountOriginal: cost, balance, amount: balance }],
      transactions: { [asset.id]: [...applications] } }), user, item);
    const [row] = db.tables().investments;
    const movements = db.tables().investment_movements.map((movement) => ({ date: movement.occurred_on, kind: movement.kind, amount: movement.amount_cents }));
    return [row.bank_cost_cents, withAnalysis(investmentFromRow(row), noMarketData(), '2026-12-29', movements).position.gain];
  };
}
/** No old cost, and on the screen either the right gain or none. */
const without = (answer, gain, name) => {
  assert.equal(answer[0], null, name);
  assert.ok(answer[1] === undefined || answer[1] === gain, `${name}: ${answer[1]}`);
};

test('D1a: a large application read without the bank cost does not show as gain', async () => {
  for (const [name, asset] of fixedCases) {
    const read = readings(asset);
    await read(50_000, 50_100);
    without(await read(null, 100_100, 50_000), 10_000, name);
    without(await read(null, 100_100), 10_000, name);
  }
});

test('D1b: ten small applications in a row do not add up to a gain', async () => {
  for (const [name, asset] of fixedCases) {
    const read = readings(asset);
    await read(50_000, 50_000);
    for (let n = 1; n <= 10; n++) without(await read(null, 50_000 + n * 500, 500), 0, `${name} ${n}`);
  }
});

test('D1c: the cost comes back with the next reading that brings it', async () => {
  for (const [name, asset] of fixedCases) {
    const read = readings(asset);
    await read(50_000, 50_100);
    without(await read(null, 50_600, 500), 10_000, name);
    assert.deepEqual(await read(50_500, 50_600), [5_050_000, 10_000], name);
  }
});
