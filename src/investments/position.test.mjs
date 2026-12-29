// Preço médio e custo: só o que as movimentações explicam. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTradable, positionOf, tradeOf } from './position.ts';

const buy = (date, quantity, price, extra = {}) => ({ date, kind: 'contribution', type: 'BUY', quantity, unitPrice: price, gross: Math.round(quantity * price * 100), amount: Math.round(quantity * price * 100), ...extra });
const sell = (date, quantity, price) => ({ date, kind: 'withdrawal', type: 'SELL', quantity, unitPrice: price, gross: Math.round(quantity * price * 100), amount: Math.round(quantity * price * 100) });
const stock = (quantity, value, extra = {}) => ({ tradable: true, quantity, value, ...extra });

test('compras em preços diferentes: média ponderada, ganho em R$ e %', () => {
  const position = positionOf(stock(150, 600_000), [buy('2026-03-10', 100, 30), buy('2026-05-02', 50, 36)]);
  assert.equal(position.basis, 'history');
  assert.equal(position.cost, 480_000);
  assert.equal(position.average, 3200);
  assert.equal(position.gain, 120_000);
  assert.equal(position.gainPct, 25);
  assert.deepEqual(position.trades.map((t) => [t.date, t.side, t.quantity, t.unitPrice, t.total]), [
    ['2026-05-02', 'buy', 50, 3600, 180_000], ['2026-03-10', 'buy', 100, 3000, 300_000],
  ]);
});

test('venda parcial reduz a quantidade e não muda a média', () => {
  const position = positionOf(stock(90, 360_000), [buy('2026-03-10', 100, 30), buy('2026-04-01', 50, 36), sell('2026-06-01', 60, 50)]);
  assert.equal(position.average, 3200);
  assert.equal(position.cost, 288_000);
  assert.equal(position.gain, 72_000);
});

test('venda total e recompra recomeça a média', () => {
  const position = positionOf(stock(10, 45_000), [buy('2026-02-01', 100, 30), sell('2026-03-01', 100, 33), buy('2026-04-01', 10, 40)]);
  assert.equal(position.basis, 'history');
  assert.equal(position.average, 4000);
  assert.equal(position.cost, 40_000);
});

test('5: compra e venda no mesmo dia, sem custo do banco, é histórico incompleto', () => {
  const rebought = [buy('2026-01-05', 100, 10), sell('2026-04-01', 100, 20), buy('2026-04-01', 100, 20)];
  const without = positionOf(stock(100, 200_000), rebought);
  assert.deepEqual([without.basis, without.average, without.gain], ['incomplete', undefined, undefined]);
  const bank = positionOf(stock(100, 200_000, { bankCost: 200_000 }), rebought);
  assert.deepEqual([bank.basis, bank.average, bank.gain], ['bank', 2000, 0]);
});

test('3: operação que falta ou custo do banco a mais de 1% do histórico não viram média do histórico', () => {
  const movements = [buy('2026-03-10', 100, 30)];
  const apart = positionOf(stock(100, 300_000, { bankCost: 233_333 }), movements);
  assert.deepEqual([apart.basis, apart.cost, apart.average], ['incomplete', undefined, undefined]);
  const holed = positionOf(stock(100, 300_000, { bankCost: 233_333, gap: true }), movements);
  assert.deepEqual([holed.basis, holed.cost, holed.gain], ['bank', 233_333, 66_667]);
  assert.equal(positionOf(stock(100, 300_000, { gap: true }), movements).basis, 'incomplete');
  // Taxas que o banco deixa de fora cabem na folga.
  assert.equal(positionOf(stock(100, 330_000, { bankCost: 299_000 }), movements).basis, 'history');
});

test('4: fora de ação, FII e ETF, bater a quantidade não prova nada', () => {
  const newest = { date: '2026-11-02', kind: 'contribution', type: 'BUY', quantity: 1, amount: 100_000, gross: 100_000 };
  const position = positionOf({ tradable: false, quantity: 1, value: 610_000, issuedOn: '2024-01-10' }, [newest]);
  assert.deepEqual([position.basis, position.cost, position.gain], ['incomplete', undefined, undefined]);
  // Na emissão, mas as quantidades não fecham: falta operação.
  const atIssue = { ...newest, date: '2026-03-02' };
  assert.equal(positionOf({ tradable: false, quantity: 6, value: 610_000, issuedOn: '2026-03-02' }, [atIssue]).basis, 'incomplete');
});

test('taxas detalhadas entram no custo da compra; na venda não mexem na média', () => {
  const position = positionOf(stock(5, 20_000), [buy('2026-03-10', 10, 30, { fees: 500 }), { ...sell('2026-04-10', 5, 35), fees: 400 }]);
  assert.equal(position.average, 3050);
});

test('desdobramento (a Pluggy não informa): sem média inventada; usa o custo do banco se houver', () => {
  const movements = [buy('2026-03-10', 100, 30)];
  const without = positionOf(stock(200, 320_000), movements);
  assert.equal(without.basis, 'incomplete');
  assert.equal(without.average, undefined);
  assert.equal(without.cost, undefined);
  assert.equal(without.gain, undefined);
  assert.equal(without.trades.length, 1, 'as compras lidas continuam na lista');
  const bank = positionOf(stock(200, 320_000, { bankCost: 300_000 }), movements);
  assert.equal(bank.basis, 'bank');
  assert.equal(bank.average, 1500);
  assert.equal(bank.gain, 20_000);
});

test('histórico incompleto: compra anterior à janela, venda maior que o lido, quantidade faltando ou entrada por transferência', () => {
  const cases = {
    'só parte das compras': [stock(150, 500_000), [buy('2026-03-10', 50, 30)]],
    'vendeu mais do que se leu': [stock(100, 500_000), [buy('2026-03-10', 50, 30), sell('2026-04-10', 60, 30), buy('2026-05-10', 110, 30)]],
    'movimento sem quantidade (gravado antes das colunas novas)': [stock(100, 500_000), [{ date: '2026-03-10', kind: 'contribution', amount: 300_000 }]],
    'transferência de entrada, sem preço de compra': [stock(100, 500_000), [{ date: '2026-03-10', kind: 'contribution', type: 'TRANSFER', quantity: 100, amount: 300_000 }]],
    'nenhuma movimentação': [stock(100, 500_000), []],
  };
  for (const [name, [input, movements]] of Object.entries(cases)) {
    const position = positionOf(input, movements);
    assert.equal(position.basis, 'incomplete', name);
    assert.equal(position.average, undefined, name);
  }
});

test('transferência de saída mantém a média; amortização devolve custo; provento não conta', () => {
  const out = positionOf(stock(60, 200_000), [buy('2026-03-10', 100, 30), { date: '2026-04-10', kind: 'withdrawal', type: 'TRANSFER', quantity: 40, amount: 1 }]);
  assert.equal(out.average, 3000);
  const fii = positionOf(stock(10, 100_000), [
    buy('2026-03-10', 10, 100),
    { date: '2026-04-10', kind: 'withdrawal', type: 'AMORTIZATION', amount: 5_000 },
    { date: '2026-05-10', kind: 'distribution', type: 'INTEREST', amount: 900 },
  ]);
  assert.equal(fii.cost, 95_000);
  assert.equal(fii.average, 9500);
  assert.deepEqual(fii.trades.map((t) => t.side), ['amortization', 'buy']);
});

test('quantidades fracionadas fecham sem sobra de arredondamento', () => {
  const position = positionOf(stock(0.3, 3_600), [buy('2026-03-10', 0.1, 100), buy('2026-03-11', 0.2, 100)]);
  assert.equal(position.basis, 'history');
  assert.equal(Math.round(position.average), 10_000);
});

test('preço informado que não bate com o total (fator de lote) dá lugar a total ÷ quantidade', () => {
  assert.equal(tradeOf({ date: '2026-01-01', kind: 'contribution', type: 'BUY', quantity: 100, unitPrice: 3000, gross: 300_000, amount: 300_000 }).unitPrice, 3000);
  assert.equal(tradeOf({ date: '2026-01-01', kind: 'contribution', type: 'BUY', quantity: 100, unitPrice: 30, gross: 300_000, amount: 300_000 }).unitPrice, 3000);
});

test('renda fixa: custo do banco primeiro; sem ele, só se as aplicações começam na emissão', () => {
  const application = { date: '2026-03-02', kind: 'contribution', type: 'BUY', amount: 100_000, gross: 100_000 };
  const cdb = { tradable: false, value: 110_000, issuedOn: '2026-03-02' };
  const bank = positionOf({ ...cdb, bankCost: 90_000 }, [application]);
  assert.deepEqual([bank.basis, bank.cost, bank.average], ['bank', 90_000, undefined]);
  const read = positionOf(cdb, [application]);
  assert.deepEqual([read.basis, read.cost, read.gain, read.average], ['history', 100_000, 10_000, undefined]);
  assert.equal(positionOf({ ...cdb, issuedOn: '2024-01-10' }, [application]).basis, 'incomplete', 'emitido antes do que se leu');
  assert.equal(positionOf(cdb, [application, { date: '2026-04-02', kind: 'withdrawal', type: 'SELL', amount: 20_000 }]).basis, 'incomplete', 'resgate sem quantidade');
});

test('só ações, FIIs e ETFs têm preço médio', () => {
  assert.deepEqual(['EQUITY', 'ETF', 'FIXED_INCOME', 'MUTUAL_FUND', undefined].map(isTradable), [true, true, false, false, false]);
});

test('a position the bank stopped informing shows its cost or "incomplete", never an average or a result', () => {
  const buys = [{ date: '2026-03-02', kind: 'contribution', amount: 300000, type: 'BUY', quantity: 100, unitPrice: 30 }];
  const held = { tradable: true, quantity: 100, value: 350000, stale: true };
  const cases = [
    [positionOf(held, buys), 'history', 300000],
    [positionOf({ ...held, bankCost: 310000 }, []), 'bank', 310000],
    [positionOf(held, []), 'incomplete', undefined],
    [positionOf({ ...held, quantity: 0, bankCost: 310000 }, []), 'incomplete', undefined],
    [positionOf({ tradable: false, quantity: 0, value: 0, bankCost: 310000 }, []), 'bank', 310000],
    [positionOf({ tradable: true, quantity: 0, value: 0 }, buys), 'incomplete', undefined],
    [positionOf({ tradable: false, quantity: 0, value: 0 }, []), 'incomplete', undefined],
  ];
  for (const [position, basis, cost] of cases) {
    assert.equal(position.basis, basis);
    assert.equal(position.cost, cost);
    for (const key of ['average', 'gain', 'gainPct']) assert.equal(position[key], undefined, `${basis}: ${key}`);
  }
});
