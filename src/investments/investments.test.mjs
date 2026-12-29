import assert from 'node:assert/strict';
import { test } from 'node:test';
import { businessDaysBetween, interestDays, isBusinessDay, dayNumber } from './calendar.ts';
import { cdiReturn, curveFactor, incomeTaxRate, isTaxExempt, taxOnRedemption } from './curve.ts';
import { emptyRates, ratesFromRows } from './rates.ts';
import { findBond, parseTreasuryCsv, treasuryMarketValue } from './treasury.ts';
import { analyzeInvestment, leftOut, monthlyReturns, periodGain } from './analysis.ts';

const near = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not near ${expected}`);

/** Constant daily CDI of `percent` on every business day from `from` up to (not including) `to`. */
function flatCdi(from, to, percent) {
  const rates = emptyRates();
  for (let day = dayNumber(from); day < dayNumber(to); day++) {
    if (isBusinessDay(day)) rates.cdi.set(new Date(day * 86_400_000).toISOString().slice(0, 10), percent);
  }
  return rates;
}

test('the ANBIMA calendar skips weekends, fixed holidays, Carnival, Good Friday and Corpus Christi', () => {
  const closed = ['2026-02-16', '2026-02-17', '2026-04-03', '2026-06-04', '2026-12-25', '2026-11-20', '2026-12-19'];
  for (const day of closed) assert.equal(isBusinessDay(dayNumber(day)), false, day);
  assert.equal(isBusinessDay(dayNumber('2026-12-24')), true);
  assert.equal(isBusinessDay(dayNumber('2023-11-20')), true);
  assert.equal(businessDaysBetween('2026-12-21', '2026-12-28'), 4);
  assert.equal(businessDaysBetween('2026-12-28', '2026-12-21'), 0);
  assert.deepEqual(interestDays('2026-12-18', '2026-12-22'), ['2026-12-18', '2026-12-21']);
});

test('prefixed grows by the annual rate over 252 business days', () => {
  const du = businessDaysBetween('2026-01-02', '2026-12-18');
  const result = curveFactor('prefixed', 12, '2026-01-02', '2026-12-18', emptyRates());
  near(result.factor, 1.12 ** (du / 252));
  assert.equal(curveFactor('prefixed', 12, '2026-12-18', '2026-12-18', emptyRates()).factor, 1);
});

test('CDI at 110% takes 110% of each published daily rate, and a small rate is a spread over the CDI', () => {
  const rates = flatCdi('2026-11-02', '2026-12-18', 0.05);
  const days = interestDays('2026-11-02', '2026-12-18').length;
  near(curveFactor('cdi', 110, '2026-11-02', '2026-12-18', rates).factor, (1 + 0.0005 * 1.1) ** days);
  near(curveFactor('cdi', 100, '2026-11-02', '2026-12-18', rates).factor, (1 + 0.0005) ** days);
  near(curveFactor('cdi', 2, '2026-11-02', '2026-12-18', rates).factor, (1.0005 * 1.02 ** (1 / 252)) ** days);
  assert.equal(curveFactor('cdi', 110, '2026-11-02', '2026-12-18', emptyRates()), null);
});

test('the last days without a published rate repeat the last known one and are counted as estimated', () => {
  const rates = flatCdi('2026-12-01', '2026-12-15', 0.05);
  const result = curveFactor('cdi', 100, '2026-12-01', '2026-12-18', rates);
  assert.equal(result.estimated, 3);
  assert.equal(result.observed + result.estimated, interestDays('2026-12-01', '2026-12-18').length);
  near(result.factor, 1.0005 ** (result.observed + result.estimated));
});

test('Selic follows its own daily series and IPCA+ combines the month and the real rate', () => {
  const selic = emptyRates();
  for (const day of interestDays('2026-12-01', '2026-12-10')) selic.selic.set(day, 0.05);
  near(curveFactor('selic', 0, '2026-12-01', '2026-12-10', selic).factor, 1.0005 ** interestDays('2026-12-01', '2026-12-10').length);

  const rates = ratesFromRows([{ series: 'ipca', ref_date: '2026-11-01', value: '0.40' }, { series: 'ipca', ref_date: '2026-12-01', value: '0.50' }]);
  const result = curveFactor('ipca', 6, '2026-11-01', '2026-12-01', rates);
  near(result.factor, 1.004 * 1.06 ** (businessDaysBetween('2026-11-01', '2026-12-01') / 252));
  // Money applied on the 17th of December only takes the rest of the month, pro rata by business days.
  const partial = curveFactor('ipca', 0, '2026-12-17', '2026-12-31', rates);
  const inMonth = businessDaysBetween('2026-11-30', '2026-12-31');
  near(partial.factor, 1.005 ** (interestDays('2026-12-17', '2026-12-31').length / inMonth));
});

test('a matured title stops yielding on its maturity date', () => {
  const rates = flatCdi('2026-06-01', '2026-12-28', 0.05);
  const title = { name: 'CDB', assetClass: 'fixed_income', value: 100_000, contributed: 90_000, updatedOn: '2026-12-01', source: 'pluggy',
    indexer: 'cdi', ratePct: 100, issuedOn: '2026-06-01', maturesOn: '2026-12-10' };
  const at = (today) => analyzeInvestment(title, { today, rates, treasury: [] });
  assert.deepEqual(at('2026-12-28'), at('2026-12-10'));
  assert.ok(at('2026-12-10').value > 100_000);
});

test('cdiReturn accumulates the CDI in percent and is null without data', () => {
  const rates = flatCdi('2026-12-01', '2026-12-18', 0.05);
  near(cdiReturn('2026-12-01', '2026-12-18', rates), (1.0005 ** interestDays('2026-12-01', '2026-12-18').length - 1) * 100);
  assert.equal(cdiReturn('2026-12-01', '2026-12-18', emptyRates()), null);
});

test('regressive income tax and IOF on redemption', () => {
  assert.deepEqual([180, 181, 360, 361, 720, 721].map(incomeTaxRate), [0.225, 0.2, 0.2, 0.175, 0.175, 0.15]);
  const early = taxOnRedemption(1000, 10);
  near(early.iof, 660);
  near(early.ir, 340 * 0.225);
  assert.deepEqual(taxOnRedemption(1000, 400, true), { iof: 0, ir: 0, irRate: 0 });
  near(taxOnRedemption(1000, 400).ir, 175);
  assert.equal(taxOnRedemption(-50, 400).ir, 0);
  assert.ok(isTaxExempt('LCI Banco Inter') && isTaxExempt('x', 'LCA') && !isTaxExempt('CDB Banco Inter'));
});

const treasuryCsv = [
  'Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha',
  'Tesouro Selic;01/03/2029;18/12/2026;0,05;0,06;20529,33;20514,34;20514,34',
  'Tesouro IPCA+;15/05/2035;18/12/2026;7,42;7,54;2640,67;2613,47;2613,47',
  'Tesouro IPCA+;15/08/2032;18/12/2026;7,47;7,59;3200,37;3177,05;3177,05',
  'Tesouro IPCA+;15/05/2035;17/12/2026;7,40;7,52;2641,00;2615,00;2615,00',
  'Tesouro IPCA+;15/05/2035;16/12/2026;7,40;7,52;2641,00;2616,00;2616,00',
  'Tesouro IPCA+;15/05/20',
].join('\n');

test('the Treasury CSV is read from its beginning, newest days only, dropping the cut last line', () => {
  const prices = parseTreasuryCsv(treasuryCsv, 2);
  assert.equal(prices.length, 4);
  assert.deepEqual(prices[1], { bond: 'Tesouro IPCA+', matures_on: '2035-05-15', ref_date: '2026-12-18', buy_pu: 2640.67, sell_pu: 2613.47, sell_rate: 7.54 });
  assert.deepEqual(new Set(prices.map((p) => p.ref_date)), new Set(['2026-12-18', '2026-12-17']));
  assert.deepEqual(parseTreasuryCsv('nada;aqui\n1;2'), []);
});

test('a bond is found by family and maturity, or by the year in its name when that is unique', () => {
  const prices = parseTreasuryCsv(treasuryCsv, 2);
  assert.deepEqual(findBond(prices, 'Tesouro IPCA+ 2035', 'ipca', '2035-05-15'), { bond: 'Tesouro IPCA+', matures_on: '2035-05-15' });
  assert.deepEqual(findBond(prices, 'Tesouro IPCA+ 2035', null, null), { bond: 'Tesouro IPCA+', matures_on: '2035-05-15' });
  assert.deepEqual(findBond(prices, 'Tesouro Selic 2029', 'selic', '2029-03-01'), { bond: 'Tesouro Selic', matures_on: '2029-03-01' });
  assert.equal(findBond(prices, 'Tesouro IPCA+ 2045', 'ipca', '2045-05-15'), null);
  assert.equal(findBond(prices, 'CDB Banco X', 'cdi', '2030-01-01'), null);
});

test('Treasury market value is quantity times the latest sell price, never from a future price', () => {
  const prices = parseTreasuryCsv(treasuryCsv, 2);
  const holding = { name: 'Tesouro IPCA+ 2035', indexer: 'ipca', maturesOn: '2035-05-15', quantity: 2 };
  const result = treasuryMarketValue(prices, holding, '2026-12-21');
  near(result.value, 2 * 2613.47);
  assert.equal(result.priceDate, '2026-12-18');
  near(treasuryMarketValue(prices, holding, '2026-12-17').value, 2 * 2615);
  assert.equal(treasuryMarketValue(prices, { ...holding, quantity: 0 }, '2026-12-21'), null);
  assert.equal(treasuryMarketValue(prices, holding, '2035-05-15'), null);
});

const cdb = {
  name: 'CDB Banco Fictício', assetClass: 'fixed_income', source: 'pluggy', indexer: 'cdi', ratePct: 110,
  value: 1_050_000, contributed: 1_000_000, updatedOn: '2026-12-15', issuedOn: '2026-06-01',
};

test('an imported CDB is moved along the curve from the last balance to today', () => {
  const rates = flatCdi('2026-06-01', '2026-12-21', 0.05);
  const result = analyzeInvestment(cdb, { today: '2026-12-21', rates, treasury: [] });
  const days = interestDays('2026-12-15', '2026-12-21').length;
  assert.equal(result.basis, 'curve');
  assert.equal(result.estimated, true);
  assert.equal(result.value, Math.round(1_050_000 * (1 + 0.0005 * 1.1) ** days));
  near(result.profitPct, ((result.value - 1_000_000) / 1_000_000) * 100);
  assert.ok(result.curve.gross > 1_000_000 && result.curve.net < result.curve.gross && result.curve.net > 1_000_000);
  const benchmark = cdiReturn('2026-06-01', '2026-12-21', rates);
  near(result.cdiShare, (result.profitPct / benchmark) * 100);
});

test('what was typed by hand is left exactly as it was', () => {
  const rates = flatCdi('2026-06-01', '2026-12-21', 0.05);
  const manual = { ...cdb, source: 'manual', indexer: null, ratePct: null, issuedOn: null };
  const result = analyzeInvestment(manual, { today: '2026-12-21', rates, treasury: [] });
  assert.deepEqual(result, { value: 1_050_000, basis: 'reported', estimated: false, profit: 50_000, profitPct: 5 });
});

test('without published rates the reported balance stays and nothing is invented', () => {
  const result = analyzeInvestment(cdb, { today: '2026-12-21', rates: emptyRates(), treasury: [] });
  assert.equal(result.basis, 'reported');
  assert.equal(result.value, 1_050_000);
  assert.equal(result.cdiShare, undefined);
  assert.equal(result.curve, undefined);
});

test('a Treasury bond is valued at the market price, unless the price does not fit the reported balance', () => {
  const prices = parseTreasuryCsv(treasuryCsv, 2);
  const bond = {
    name: 'Tesouro IPCA+ 2035', assetClass: 'fixed_income', source: 'pluggy', indexer: 'ipca', ratePct: 7, maturesOn: '2035-05-15',
    quantity: 2, value: 520_000, contributed: 500_000, updatedOn: '2026-12-15', issuedOn: '2026-01-10',
  };
  const context = { today: '2026-12-21', rates: emptyRates(), treasury: prices };
  const market = analyzeInvestment(bond, context);
  assert.equal(market.basis, 'market');
  assert.equal(market.value, Math.round(2 * 2613.47 * 100));
  assert.deepEqual(market.market, { price: 2613.47, date: '2026-12-18' });
  const wrong = analyzeInvestment({ ...bond, quantity: 200 }, context);
  assert.equal(wrong.basis, 'reported');
  assert.equal(wrong.value, 520_000);
});

const flat = (investmentId, points) => points.map(([date, value]) => ({ investmentId, date, value }));

test('monthly return: an application is never profit (Modified Dietz) and the months are chained', () => {
  const valuations = [
    ...flat('a', [['2026-01-01', 10_000], ['2026-01-31', 15_150], ['2026-02-28', 15_300]]),
  ];
  const flows = [{ investmentId: 'a', date: '2026-01-16', kind: 'contribution', amount: 5_000 }];
  const rates = flatCdi('2026-01-01', '2026-03-01', 0.04);
  const [january, february] = monthlyReturns(valuations, flows, rates);
  const weight = (dayNumber('2026-01-31') - dayNumber('2026-01-16')) / 30;
  near(january.returnPct, (150 / (10_000 + 5_000 * weight)) * 100, 1e-9);
  assert.equal(january.month, '2026-01');
  near(february.returnPct, (150 / 15_150) * 100, 1e-9);
  near(february.accumulatedPct, ((1 + january.returnPct / 100) * (1 + february.returnPct / 100) - 1) * 100, 1e-9);
  assert.ok(january.cdiPct > 0 && february.cdiAccumulatedPct > january.cdiAccumulatedPct);
});

test('monthly return: money in with no growth is 0%, a redemption is not a loss, a new asset starts at its second valuation', () => {
  const valuations = [
    ...flat('a', [['2026-03-01', 100], ['2026-03-20', 200]]),
    ...flat('b', [['2026-03-01', 1_000], ['2026-03-20', 400]]),
    ...flat('new', [['2026-03-20', 9_999]]),
  ];
  const flows = [
    { investmentId: 'a', date: '2026-03-10', kind: 'contribution', amount: 100 },
    { investmentId: 'b', date: '2026-03-10', kind: 'withdrawal', amount: 600 },
  ];
  const [march] = monthlyReturns(valuations, flows, emptyRates());
  near(march.returnPct, 0, 1e-9);
  assert.equal(march.cdiPct, null);
  assert.deepEqual(monthlyReturns([], [], emptyRates()), []);
});

test('monthly return ignores a jump that no movement explains', () => {
  const valuations = flat('a', [['2026-04-01', 100], ['2026-04-20', 100_000]]);
  assert.deepEqual(monthlyReturns(valuations, [], emptyRates()), []);
});

test('with several applications each one grows from its own day, so a 100% CDI asset yields 100% of the CDI', () => {
  const rates = flatCdi('2026-01-01', '2026-12-21', 0.05);
  const lots = [{ date: '2026-02-02', amount: 1_000_000 }, { date: '2026-10-01', amount: 500_000 }];
  const grown = (lot) => lot.amount * 1.0005 ** interestDays(lot.date, '2026-12-21').length;
  const input = {
    name: 'CDB 100% CDI', assetClass: 'fixed_income', source: 'pluggy', indexer: 'cdi', ratePct: 100, issuedOn: '2026-02-02',
    value: Math.round(lots.reduce((sum, lot) => sum + grown(lot), 0)), contributed: 1_500_000, updatedOn: '2026-12-21', lots,
  };
  const result = analyzeInvestment(input, { today: '2026-12-21', rates, treasury: [] });
  near(result.cdiShare, 100, 0.01);
  assert.equal(result.curve.gross, input.value);
  assert.ok(result.curve.net < result.curve.gross);
  // Counted as one application on the first day it would look like 63% of the CDI.
  const single = analyzeInvestment({ ...input, lots: undefined }, { today: '2026-12-21', rates, treasury: [] });
  assert.ok(single.cdiShare < 80);
  // A redemption is money out, never a loss.
  const withdrawn = analyzeInvestment({ ...input, value: Math.round(input.value - 200_000 * 1.0005 ** interestDays('2026-11-01', '2026-12-21').length), contributed: 1_300_000,
    lots: [...lots, { date: '2026-11-01', amount: -200_000 }] }, { today: '2026-12-21', rates, treasury: [] });
  near(withdrawn.cdiShare, 100, 0.01);
});

test('the share of the CDI compares before taxes with before taxes: a net balance does not make 100% look like 80%', () => {
  const rates = flatCdi('2026-03-02', '2026-12-21', 0.05);
  const gross = Math.round(1_000_000 * 1.0005 ** interestDays('2026-03-02', '2026-12-21').length);
  const value = Math.round(gross - (gross - 1_000_000) * 0.2);
  const input = { ...cdb, ratePct: 100, issuedOn: '2026-03-02', updatedOn: '2026-12-21', value };
  const context = { today: '2026-12-21', rates, treasury: [] };
  const result = analyzeInvestment({ ...input, grossValue: gross }, context);
  near(result.cdiShare, 100, 0.01);
  // What is shown as the balance and the result stay net of taxes.
  assert.equal(result.value, value);
  assert.equal(result.profit, value - 1_000_000);
  near(analyzeInvestment(input, context).cdiShare, 80, 0.01);
  // The gross balance follows the curve up to today as well.
  const earlier = Math.round(1_000_000 * 1.0005 ** interestDays('2026-03-02', '2026-12-15').length);
  near(analyzeInvestment({ ...input, updatedOn: '2026-12-15', value: earlier - 5_000, grossValue: earlier }, context).cdiShare, 100, 0.01);
});

test('monthly return uses the gross balances when both ends have them, and the net ones around a redemption', () => {
  const rates = flatCdi('2026-06-01', '2026-08-01', 0.05);
  const july = 1.0005 ** interestDays('2026-07-01', '2026-07-31').length;
  const points = [
    { investmentId: 'a', date: '2026-07-01', value: 1_080_000, gross: 1_100_000 },
    { investmentId: 'a', date: '2026-07-31', value: 1_080_000 + 0.8 * 1_100_000 * (july - 1), gross: 1_100_000 * july },
  ];
  const [month] = monthlyReturns(points, [], rates);
  near(month.returnPct, month.cdiPct, 1e-9);
  // An old valuation without the gross balance is never paired with a gross one.
  const [mixed] = monthlyReturns([{ ...points[0], gross: undefined }, { ...points[1], value: 1_080_000 }], [], rates);
  near(mixed.returnPct, 0, 1e-9);
  // Redemptions are recorded net of the tax withheld: the tax is not a loss.
  const redeemed = [points[0], { investmentId: 'a', date: '2026-07-31', value: 540_000, gross: 550_000 }];
  near(monthlyReturns(redeemed, [{ investmentId: 'a', date: '2026-07-31', kind: 'withdrawal', amount: 540_000 }], rates)[0].returnPct, 0, 1e-9);
});

test('gain in the period: applications, redemptions and a bank connected midway are not profit', () => {
  const valuations = [
    ...flat('a', [['2026-11-28', 100_000], ['2026-12-10', 201_000], ['2026-12-20', 202_000]]),
    ...flat('b', [['2026-11-28', 50_000], ['2026-12-20', 20_500]]),
    // First seen on Dec 15, applied months before.
    ...flat('new', [['2026-12-15', 900_000], ['2026-12-20', 901_000]]),
  ];
  const flows = [
    { investmentId: 'a', date: '2026-12-10', kind: 'contribution', amount: 100_000 },
    { investmentId: 'b', date: '2026-12-05', kind: 'withdrawal', amount: 30_000 },
    { investmentId: 'new', date: '2026-02-01', kind: 'contribution', amount: 800_000 },
  ];
  const result = periodGain(valuations, flows, '2026-12-01');
  assert.equal(result.gain, 2_000 + 500 + 1_000);
  assert.equal(result.cashIn, 70_000);
  assert.ok(result.gainPct > 0 && result.gainPct < 0.4);
  // Only what ends inside the period counts, and everything counts from "".
  assert.equal(periodGain(valuations, flows, '2026-12-16').gain, 1_000 + 500 + 1_000);
  assert.equal(periodGain(valuations, flows, '').gain, 3_500);
  assert.equal(periodGain(flat('a', [['2026-12-01', 100]]), [], ''), null);
  assert.equal(periodGain(valuations, flows, '2027-01-01'), null);
  // An asset gone without a movement is a missing record, not a loss; a real loss is one.
  assert.equal(periodGain(flat('a', [['2026-12-01', 100_000], ['2026-12-10', 0]]), [], ''), null);
  assert.equal(periodGain(flat('a', [['2026-12-01', 100_000], ['2026-12-10', 70_000]]), [], '').gain, -30_000);
});

// Line of the portfolio's top: no gain or loss that did not happen (days of December 2026).
const balances = (points, fixed) => flat('a', points.map(([day, value]) => [`2026-12-${day}`, value])).map((point) => ({ ...point, ...(fixed && { fixed }) }));
const redemption = (day, amount) => ({ investmentId: 'a', date: `2026-12-${day}`, kind: 'withdrawal', amount });
const monthOf = (valuations, flows) => monthlyReturns(valuations, flows, emptyRates()).map(({ returnPct }) => Math.round(returnPct * 10) / 10);

test('a: fixed income down 40% with no redemption reported is not shown as a loss', () => {
  const valuations = balances([['01', 100_000], ['02', 60_000]], true);
  assert.equal(periodGain(valuations, [], ''), 'unsure');
  assert.deepEqual(monthOf(valuations, []), []);
});

test('b: fixed income up 30% with no application reported is not shown as a gain', () => {
  const valuations = balances([['01', 100_000], ['02', 130_000]], true);
  assert.equal(periodGain(valuations, [], ''), 'unsure');
  assert.deepEqual(monthOf(valuations, []), []);
});

test('c: a redemption dated a day after the balance fell belongs to the fall', () => {
  for (const fixed of [true, false]) {
    const valuations = balances([['01', 100_000], ['02', 40_000], ['03', 40_000]], fixed);
    const flows = [redemption('03', 60_000)];
    assert.equal(periodGain(valuations, flows, '').gain, 0, `fixed ${fixed}`);
    assert.deepEqual(monthOf(valuations, flows), [0]);
    // Also while no balance after the redemption was saved yet.
    assert.equal(periodGain(valuations.slice(0, 2), flows, '').gain, 0);
  }
});

test('c: the same when the balance shows it days after the movement, and for an application', () => {
  const late = balances([['01', 100_000], ['02', 100_000], ['05', 40_000]], true);
  assert.equal(periodGain(late, [redemption('02', 60_000)], '').gain, 0);
  const applied = balances([['01', 100_000], ['02', 160_000], ['03', 160_000]], true);
  const flows = [{ investmentId: 'a', date: '2026-12-03', kind: 'contribution', amount: 60_000 }];
  assert.equal(periodGain(applied, flows, '').gain, 0);
  assert.deepEqual(monthOf(applied, flows), [0]);
});

test('a bank that takes long to update the balance does not turn into a gain or a loss', () => {
  // Redemption dated on the 2nd; the balance only falls on the 12th, with the price a little higher.
  const lagging = balances([['01', 100_000], ['02', 100_000], ['05', 100_000], ['12', 61_000]]);
  assert.equal(periodGain(lagging, [redemption('02', 40_000)], '').gain, 1_000);
  // Or the balance falls first and the movement is dated 10 days later.
  const early = balances([['01', 100_000], ['02', 60_000], ['11', 60_000], ['12', 60_000]], true);
  assert.equal(periodGain(early, [redemption('12', 40_000)], '').gain, 0);
  // Back after a long silence.
  const silent = [...balances([['01', 100_000], ['02', 100_000]]), { investmentId: 'a', date: '2027-03-01', value: 60_500 }];
  assert.equal(periodGain(silent, [redemption('02', 40_000)], '').gain, 500);
});

test('d: a redemption the last balance does not show is not turned into a gain', () => {
  for (const fixed of [true, false]) {
    // The bank stopped informing after this reading.
    const valuations = balances([['01', 100_000], ['02', 100_000]], fixed);
    assert.equal(periodGain(valuations, [redemption('02', 40_000)], ''), 'unsure', `fixed ${fixed}`);
    assert.deepEqual(monthOf(valuations, [redemption('02', 40_000)]), []);
  }
});

test('a share that really fell keeps showing the fall, also next to a sale', () => {
  const fallen = balances([['01', 100_000], ['02', 60_000]]);
  assert.equal(periodGain(fallen, [], '').gain, -40_000);
  assert.deepEqual(monthOf(fallen, []), [-40]);
  // Fell 40% and part was sold the next day: the sale explains its own drop and stays there.
  const sold = balances([['01', 100_000], ['02', 60_000], ['03', 36_000]]);
  assert.equal(periodGain(sold, [redemption('03', 24_000)], '').gain, -40_000);
  // A small fall in fixed income (marked to market) is shown too.
  assert.equal(periodGain(balances([['01', 100_000], ['02', 95_000]], true), [], '').gain, -5_000);
});

test('a stretch left out does not take the other investments with it', () => {
  const valuations = [...balances([['01', 100_000], ['02', 60_000], ['03', 60_030]], true), ...flat('b', [['2026-12-01', 50_000], ['2026-12-03', 50_100]])];
  assert.equal(periodGain(valuations, [], '').gain, 30 + 100);
});

// The date rule in shares (review of 29/12): a price move as large as a trade is not the trade.
const bought = (day, amount) => ({ investmentId: 'a', date: `2026-12-${day}`, kind: 'contribution', amount });

test('D2: a purchase the balance does not show yet leaves a real rise alone', () => {
  const rose = balances([['01', 2_000_000], ['02', 2_100_000]]);
  assert.equal(periodGain(rose, [bought('03', 100_000)], '').gain, 100_000);
});

test('D2: a sale after a real fall of the same size is right once the next balance arrives', () => {
  const fallen = balances([['01', 2_000_000], ['02', 1_600_000], ['03', 1_200_000]]);
  assert.equal(periodGain(fallen, [redemption('03', 400_000)], '').gain, -400_000);
});

test('D2: a purchase from before the first balance does not swallow the rise of the first days', () => {
  const rose = balances([['02', 2_000_000], ['03', 2_100_000]]);
  assert.equal(periodGain(rose, [bought('01', 100_000)], '').gain, 100_000);
  assert.deepEqual(monthOf(rose, [bought('01', 100_000)]), [5]);
});

test('D2: a sale after a similar fall goes to the balance that shows the sale', () => {
  for (const points of [
    [['01', 100_000], ['02', 70_000], ['03', 70_000], ['04', 70_000], ['05', 70_000], ['06', 40_000]],
    // Sold the very next day, shown one balance later: the same distance to both falls.
    [['01', 100_000], ['02', 70_000], ['03', 70_000], ['04', 40_000]],
  ]) {
    const sale = redemption(points.at(-2)[0], 30_000);
    const result = periodGain(balances(points), [sale], '');
    assert.equal(result.gain, -30_000);
    assert.equal(Math.round(result.gainPct), -30, `${points.length} balances`);
  }
});

test('D4: the result says when it leaves out more than a tenth of the money', () => {
  const valuations = [...balances([['01', 10_000_000], ['02', 7_000_000]], true), ...flat('b', [['2026-12-01', 100_000], ['2026-12-02', 110_000]])];
  const result = periodGain(valuations, [], '');
  assert.deepEqual([result.gain, result.included], [10_000, ['b']]);
  const held = [{ id: 'a', value: 7_000_000 }, { id: 'b', value: 110_000 }, { id: 'new', value: 50_000 }, { id: 'empty', value: 0 }];
  assert.equal(leftOut(held, result), 2);
  assert.equal(leftOut([{ id: 'b', value: 1_000_000 }, { id: 'new', value: 100_000 }], result), 0);
});
