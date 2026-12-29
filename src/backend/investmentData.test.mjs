import assert from 'node:assert/strict';
import { test } from 'node:test';
import { investmentFromRow, loadHistory, loadMarketData, loadPerformance, noMarketData, ratesNeededSince, withAnalysis } from './investmentData.ts';
import { demoPortfolio } from './demoInvestments.ts';
import { createDemoService } from './demo.ts';
import { signedPercent, termsLabel } from '../investments/labels.ts';
import { assistantFacts } from '../frontend/assistantContext.ts';
import { periodGain } from '../investments/analysis.ts';
import { ratesFromRows } from '../investments/rates.ts';
import { todayInSaoPaulo } from '../date.ts';

test('terms are written in words', () => {
  assert.deepEqual([['cdi', 110], ['cdi', 2], ['selic', 0], ['selic', 0.1], ['ipca', 7.1], ['prefixed', 11.8], ['other', 5], ['cdi', null]]
    .map(([indexer, rate]) => termsLabel(indexer, rate)), ['110% do CDI', 'CDI + 2% a.a.', 'Selic', 'Selic + 0,1% a.a.', 'IPCA + 7,1% a.a.', 'Pré 11,8% a.a.', null, null]);
  assert.equal(signedPercent(1.123), '+1,12%');
  assert.equal(signedPercent(-0.5), '-0,50%');
});

test('a row of the investments table becomes an investment, hand-typed or imported', () => {
  const typed = investmentFromRow({ id: 'a', name: 'Poupança', institution: null, contributed_cents: '90000', value_cents: '100000', as_of: '2026-12-01' });
  assert.deepEqual(typed, {
    id: 'a', name: 'Poupança', institution: '', contributed: 90000, value: 100000, updatedOn: '2026-12-01', assetClass: undefined, assetCode: undefined,
    maturesOn: undefined, liquidityDays: undefined, source: 'manual',
  });
  const imported = investmentFromRow({ id: 'b', name: 'CDB', institution: 'Inter', contributed_cents: 1000000, value_cents: 1045033, as_of: '2026-12-18', asset_class: 'fixed_income',
    matures_on: '2028-06-01', source: 'pluggy', indexer: 'cdi', rate_pct: '110', issued_on: '2026-06-01', quantity: null });
  assert.equal(imported.source, 'pluggy');
  assert.equal(imported.ratePct, 110);
  assert.equal(imported.issuedOn, '2026-06-01');
  assert.equal('quantity' in imported, false);
  assert.equal('grossValue' in imported, false);
  assert.equal(investmentFromRow({ id: 'b', contributed_cents: 1, value_cents: 1045033, gross_cents: '1050010' }).grossValue, 1050010);
});

test('without market data nothing is invented: the reported balance and the result over what the bank says was applied stay', () => {
  const imported = investmentFromRow({ id: 'b', name: 'CDB', contributed_cents: 1000000, bank_cost_cents: 1000000, value_cents: 1045033, as_of: '2026-12-18', asset_class: 'fixed_income',
    source: 'pluggy', indexer: 'cdi', rate_pct: 110, issued_on: '2026-06-01' });
  const result = withAnalysis(imported, noMarketData(), '2026-12-21');
  assert.equal(result.value, 1045033);
  assert.equal(result.analysis.basis, 'reported');
  assert.equal(result.analysis.profit, 45033);
});

test('an imported asset with no cost from the bank and no history to prove it shows no result', () => {
  const imported = investmentFromRow({ id: 'b', name: 'CDB', contributed_cents: 1000000, value_cents: 1045033, as_of: '2026-12-18', asset_class: 'fixed_income',
    source: 'pluggy', issued_on: '2025-01-10' });
  const result = withAnalysis(imported, noMarketData(), '2026-12-21');
  assert.equal(result.value, 1045033);
  assert.equal(result.position.basis, 'incomplete');
  assert.equal(result.position.cost, undefined);
  assert.equal(result.position.gain, undefined);
  assert.equal(result.analysis.profit, undefined);
});

test('rates are needed from the first application of what was imported', () => {
  const items = [{ source: 'pluggy', issuedOn: '2025-03-10', updatedOn: '2026-12-01' }, { source: 'manual', updatedOn: '2020-01-01' }, { source: 'pluggy', updatedOn: '2026-11-01' }];
  assert.equal(ratesNeededSince(items, '2026-12-21'), '2025-03-10');
  assert.equal(ratesNeededSince([], '2026-12-21'), '2026-01-01');
});

test('a missing rates table (migration not applied) leaves the app working on reported balances', async () => {
  const failing = { from: () => ({ select: () => ({ gte: () => ({ order: () => ({ range: async () => ({ data: null, error: { message: 'relation "market_rates" does not exist' } }) }) }), order: () => ({ range: async () => ({ data: null, error: { message: 'x' } }) }) }) }) };
  assert.deepEqual(await loadMarketData(failing, '2020-01-01'), noMarketData());
});

test('the demo shows imported investments that update by themselves and beat the CDI month by month', async () => {
  const today = todayInSaoPaulo();
  const portfolio = demoPortfolio(today);
  const byId = Object.fromEntries(portfolio.investments.map((item) => [item.id, item]));
  assert.equal(portfolio.investments.length, 6);
  assert.ok(portfolio.investments.every((item) => item.source === 'pluggy' && item.assetClass));
  // The balance was reported a few days ago: the app moved it along the curve to today.
  assert.equal(byId['cdb-inter'].analysis.basis, 'curve');
  assert.ok(byId['cdb-inter'].analysis.estimated && byId['cdb-inter'].value > portfolio.valuations.get('cdb-inter').at(-1).value);
  assert.equal(byId['tesouro-ipca'].analysis.basis, 'market');
  assert.equal(byId['petr4'].analysis.basis, 'reported');
  // 110% of the CDI as contracted.
  const share = byId['cdb-inter'].analysis.cdiShare;
  assert.ok(share > 100 && share < 125, `CDB yields ${share}% of the CDI`);
  assert.ok(byId['cdb-inter'].analysis.curve.net < byId['cdb-inter'].analysis.curve.gross);
  const months = portfolio.performance();
  assert.ok(months.length >= 3 && months.every((month) => month.cdiPct !== null));
  assert.ok(months.at(-1).accumulatedPct !== 0 && months.at(-1).cdiAccumulatedPct > 0);

  const demo = createDemoService();
  const data = await demo.dashboard(today.slice(0, 7));
  assert.equal(data.investments.filter((item) => item.source === 'pluggy').length, 6);
  assert.equal(data.invested, data.investments.reduce((sum, item) => sum + item.value, 0));
  assert.equal((await demo.investmentPerformance()).length, months.length);
  assert.ok((await demo.investmentMovements('2000-01-01', today)).every((movement) => movement.source === 'pluggy'));
  const history = await demo.investmentHistory();
  const gain = periodGain(history.valuations, history.flows, '');
  const applied = history.flows.reduce((sum, flow) => sum + flow.amount, 0);
  assert.ok(gain.gain > 0 && gain.gain < applied * 0.3, 'the gain leaves the applications out');
  const facts = assistantFacts(data, ['portfolio']);
  assert.match(facts, /CDB Inter 110% do CDI \(valor registrado .*importado do Open Finance, rende 110% do CDI, resultado R\$\s[\d.,]+, cerca de 1\d\d% do CDI, valor atualizado na curva até hoje/);
  assert.match(facts, /Tesouro IPCA\+ 2035 .*a preço de mercado do Tesouro/);
});

test('before the migration the performance tab gets an empty answer instead of an error', async () => {
  const missingColumn = { from: () => ({ select: () => ({ eq: async () => ({ data: null, error: { message: 'column investments.source does not exist' } }) }) }) };
  assert.deepEqual(await loadPerformance(missingColumn), []);
  const offline = { from: () => { throw new Error('rede'); } };
  assert.deepEqual(await loadPerformance(offline), []);
});

test('a held position reaches the screen with no result and no yield, only what the bank said was applied', () => {
  const row = { id: 'h', name: 'CDB', contributed_cents: 1000000, value_cents: 1045033, as_of: '2026-12-18', asset_class: 'fixed_income',
    source: 'pluggy', indexer: 'cdi', rate_pct: 110, issued_on: '2026-06-01', quantity: 1000, bank_silent_since: '2026-12-29' };
  for (const bank of [1000000, null]) {
    const result = withAnalysis(investmentFromRow({ ...row, bank_cost_cents: bank }), noMarketData(), '2026-12-29');
    assert.equal(result.bankSilentSince, '2026-12-29');
    assert.equal(result.position.basis, bank ? 'bank' : 'incomplete');
    assert.equal(result.position.gain, undefined);
    assert.equal(result.position.average, undefined);
    assert.equal(result.analysis.profit, undefined);
    assert.equal(result.analysis.cdiShare, undefined);
  }
});

test('8: fixed income the bank stopped informing stays at the last value; a matured one stops at maturity', () => {
  const market = { rates: ratesFromRows(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28'].map((ref_date) => ({ series: 'cdi', ref_date, value: 0.05 }))), treasury: [] };
  const row = { id: 'c', name: 'CDB', contributed_cents: 1000000, bank_cost_cents: 1000000, value_cents: 1045033, as_of: '2026-12-18', asset_class: 'fixed_income',
    source: 'pluggy', indexer: 'cdi', rate_pct: 110, issued_on: '2026-06-01', matures_on: '2028-06-01' };
  const shown = (change) => withAnalysis(investmentFromRow({ ...row, ...change }), market, '2026-12-29');
  assert.ok(shown({}).value > 1045033, 'informed and running: the curve still moves it');
  const held = shown({ bank_silent_since: '2026-12-22' });
  assert.deepEqual([held.value, held.analysis.basis, held.analysis.estimated, held.analysis.curve], [1045033, 'reported', false, undefined]);
  const matured = { matures_on: '2026-12-22' };
  assert.equal(shown(matured).value, withAnalysis(investmentFromRow({ ...row, ...matured }), market, '2026-12-22').value);
  assert.ok(shown(matured).value < shown({}).value);
  assert.equal(shown({ ...matured, bank_silent_since: '2026-12-22' }).value, 1045033);
  const facts = assistantFacts({ month: '2026-12', invested: 1045033, investments: [shown({ bank_silent_since: '2026-12-22' })], accounts: [], recent: [] }, ['portfolio']);
  assert.match(facts, /sem atualização desde 2026-12-18/);
  assert.match(facts, /não calcular ganho/);
  assert.doesNotMatch(facts, /aplicado R\$/);
});

test('the history says which valuations are of fixed income, so a jump in them is not read as yield', async () => {
  const rows = {
    investments: [{ id: 'cdb', asset_class: 'fixed_income' }, { id: 'petr4', asset_class: 'stock' }],
    investment_valuations: ['cdb', 'petr4'].flatMap((investment_id) => [['2026-12-01', 100000], ['2026-12-02', 60000]]
      .map(([snapshot_on, value_cents]) => ({ investment_id, snapshot_on, value_cents }))),
    investment_movements: [],
  };
  const db = { from: (table) => {
    const query = { select: () => query, order: () => query, range: async () => ({ data: rows[table], error: null }) };
    return query;
  } };
  const history = await loadHistory(db);
  assert.equal(periodGain(history.valuations, history.flows, '').gain, -40000);
});
