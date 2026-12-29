import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDemoService } from './demo.ts';
import { withScene } from './demoScenes.ts';
import { panelExtras, serverDidNotAnswer } from './panel.ts';
import { todayInSaoPaulo } from '../date.ts';
import { reviewWeek, weekHistoryFrom, weekReview } from '../frontend/insights/week.ts';

const read = (data, error = null) => ({ data, error });
const row = (extra) => ({
  id: 'm1', kind: 'recurrence', status: 'applied', transaction_id: 't1', card_id: null, recurring_rule_id: 'r1', month: '2026-12-01',
  reason: 'name', confirmed_at: null, created_at: '2026-12-05T00:00:00Z',
  transactions: { occurred_on: '2026-12-05', description: 'Aluguel', amount_cents: '-180000', account_id: 'a1' }, ...extra,
});
const item = { item_id: 'i1', connector_name: 'Banco X', bank_updated_at: '2026-12-28T17:00:00Z', stale_products: ['creditCards'] };
const extras = (overrides) => panelExtras({
  matches: read([row()]), items: read([item]), cards: [{ id: 'c1', account_id: 'a2' }],
  links: read([{ item_id: 'i1', account_id: 'a1', card_id: null }, { item_id: 'i1', account_id: null, card_id: 'c1' }]), ...overrides,
});

test('monta o lançamento reconhecido e as contas do app que cada conexão alimenta', () => {
  const { matches, banks, failed } = extras();
  assert.deepEqual(matches[0].entry, { date: '2026-12-05', description: 'Aluguel', amount: -180000, accountId: 'a1' });
  assert.equal(matches[0].month, '2026-12');
  assert.equal(matches[0].recurrenceId, 'r1');
  assert.deepEqual(banks, [{ itemId: 'i1', name: 'Banco X', accountIds: ['a1', 'a2'], bankUpdatedAt: item.bank_updated_at, stale: ['creditCards'] }]);
  assert.deepEqual(failed, []);
});

test('antes das migrations é como não ter nada; falha de leitura é parte que falhou', () => {
  const before = extras({ matches: read(null, { code: 'PGRST205' }), items: read(null, { code: '42703' }) });
  assert.deepEqual(before, { matches: [], banks: [], failed: [] });
  assert.deepEqual(extras({ matches: read(null, { code: '57014' }) }).failed, ['matches']);
  assert.deepEqual(extras({ links: read(null, { message: 'TypeError: Failed to fetch' }) }).failed, ['banks']);
  assert.deepEqual(extras({ items: read(null, { code: '42501' }) }).failed, ['banks']);
});

test('servidor fora do ar não é o mesmo que pedido recusado', () => {
  assert.equal(serverDidNotAnswer(new TypeError('Failed to fetch')), true);
  assert.equal(serverDidNotAnswer({ code: '', message: 'TypeError: Load failed' }), true);
  assert.equal(serverDidNotAnswer({ message: '<html><title>503 Service Unavailable</title>' }), true);
  assert.equal(serverDidNotAnswer({ code: '42501', message: 'permission denied' }), false);
  assert.equal(serverDidNotAnswer(undefined), false);
});

test('cena de exemplo: confirmar, desfazer e confirmar de novo mudam o a pagar', async () => {
  const service = withScene(createDemoService(), 'numeros');
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()).slice(0, 7);
  const before = await service.dashboard(month);
  assert.equal(before.matches.find((match) => match.id === 'm-academia').status, 'suggested');
  await service.bankNumbers.acceptMatch('m-academia');
  const paid = await service.dashboard(month);
  assert.equal(before.toPay - paid.toPay, 8990);
  await service.bankNumbers.rejectMatch('m-academia');
  assert.equal((await service.dashboard(month)).toPay, before.toPay);
});

test('sem cena a demonstração fica como estava', () => {
  const service = createDemoService();
  assert.equal(withScene(service, null), service);
  assert.equal(withScene(service, 'outra'), service);
});

test("o banco só fica marcado quando a falha é mais nova que a última sincronização boa", () => {
  const items = read([{ ...item, last_synced_at: "2026-12-28T12:00:00+00:00" }]);
  const failure = (created_at) => ({ item_id: "i1", stage: "bills", code: "pluggy_500", created_at });
  const marked = (errors) => panelExtras({ matches: read([]), items, links: read([]), cards: [], errors }).banks[0].failed;
  assert.equal(marked(read([failure("2026-12-28T12:00:05Z"), failure("2026-12-27T12:00:00Z")])), true);
  assert.equal(marked(read([failure("2026-12-28T11:59:59Z")])), undefined);
  assert.equal(marked(read([{ ...failure("2026-12-29T00:00:00Z"), item_id: "outro" }])), undefined);
  assert.equal(marked({ data: null, error: { code: "PGRST205" } }), undefined);
  assert.equal(marked(undefined), undefined);
});

test("a cena da revisão tem uma semana abaixo do normal de 760 e outra acima", async () => {
  const today = todayInSaoPaulo();
  const { end } = reviewWeek(today);
  const review = async (scene) => weekReview(await withScene(createDemoService(), scene).entries(weekHistoryFrom(end), end), end);
  const usual = await review("numeros");
  assert.deepEqual([usual.total, usual.normal, usual.difference], [64230, 76000, -11770]);
  assert.deepEqual(usual.biggest.map((entry) => entry.amount), [-15630, -13200, -9860]);
  assert.equal((await review("maisgasto")).difference, 28230);
  assert.equal((await review("semhistorico")).normal, null);
  assert.equal((await review("vazio")).spentAnything, false);
});
