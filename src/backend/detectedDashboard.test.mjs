// O painel de verdade (o que roda em produção, não o modo demonstração) contra o banco de mentira: contas fixas saem do
// histórico, o "não é" é lembrado e o orçamento sem valor vira referência. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { broken, browser, createSupabaseService, day, month, url } from './fakePanel.mjs';
import { owner } from '../../supabase/mockRest.mjs';

test('the panel finds the fixed bills in the bank history, remembers "not a bill" and fills the budget', async () => {
  const { mock, restore } = await browser();
  try {
    const [{ id: account }] = await mock.query("insert into public.accounts(user_id, name) values ($1, 'Conta Fictícia') returning id", [owner]);
    const enter = (date, description, cents, category) => mock.query(`insert into public.transactions
      (user_id, account_id, occurred_on, description, amount_cents, kind, category, source) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [owner, account, date, description, cents, cents > 0 ? 'income' : 'expense', category, 'csv']);
    for (const [back, water, market] of [[5, 8420, 90000], [4, 9180, 95000], [3, 7960, 88000], [2, 10240, 250000], [1, 8890, 92000]]) {
      await enter(day(back, 1), 'MERCADO EXEMPLO', -market, 'Mercado');
      await enter(day(back, 27), 'SANEAMENTO EXEMPLO AGUA', -water, 'Moradia');
    }
    const service = createSupabaseService(url, 'anon-ficticia');
    let panel = await service.dashboard(month);
    assert.deepEqual(broken(mock), []);
    assert.equal(panel.failedParts?.includes('detected') ?? false, false, JSON.stringify(panel.failedParts));
    const bills = panel.recurrences.filter((rule) => rule.detected);
    assert.deepEqual(bills.map((rule) => [rule.description, rule.amount, Boolean(rule.autoRecord), rule.detected.variable]),
      [['Saneamento Exemplo Agua', -8890, false, true]]);
    const planned = panel.upcoming.filter((entry) => entry.recurrenceId === bills[0].id);
    assert.equal(planned.length, 1);
    assert.equal(planned[0].status, 'planned');
    // Five complete months: the odd one (R$ 2.602,40) doesn't move the median of R$ 1.008,90.
    assert.deepEqual(panel.budgetSource, { kind: 'estimate', months: 5 });
    assert.equal(panel.budget, 101000);
    // No subscription in this history: the screen lists none as counted.
    assert.deepEqual(panel.countedSubscriptions, []);
    // Nothing was written for any of this.
    assert.equal(Number((await mock.query('select count(*) as n from public.recurring_rules'))[0].n), 0);
    assert.equal(Number((await mock.query("select count(*) as n from public.transactions where source = 'recurring'"))[0].n), 0);

    await service.subscriptions.decide(bills[0].detected.key, 'ignored');
    panel = await service.dashboard(month);
    assert.deepEqual(broken(mock), []);
    assert.equal(panel.recurrences.some((rule) => rule.detected), false);
    assert.deepEqual(panel.dismissedBills?.map((bill) => bill.key), [bills[0].detected.key]);
  } finally {
    restore();
    await mock.db.close();
  }
});
