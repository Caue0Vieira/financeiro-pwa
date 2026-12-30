// O painel de verdade diz o que falta no patrimônio: banco que não manda investimentos e dinheiro em cofrinho.
// Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { netWorthGaps } from '../netWorth.ts';
import { todayInSaoPaulo, withPanel } from './fakePanel.mjs';

test('the panel tells which bank brings no investments and which keeps money in savings pots', async () => {
  await withPanel(async ({ mock, account, owner }) => {
    await mock.query(`insert into public.pluggy_items(user_id, item_id, connector_name, investments_status)
      values ($1, 'item-alfa', 'Banco Alfa', 'reconnect')`, [owner]);
    await mock.query(`insert into public.pluggy_accounts(user_id, item_id, pluggy_account_id, account_id)
      values ($1, 'item-alfa', 'pa-alfa', $2)`, [owner, account]);
    await mock.query(`insert into public.transactions(user_id, account_id, occurred_on, description, amount_cents, kind, category, source)
      values ($1, $2, $3, 'Dinheiro reservado Viagem', -5000, 'transfer', 'Cofrinho', 'pluggy')`, [owner, account, todayInSaoPaulo()]);
  }, async ({ service }) => {
    const panel = await service.dashboard(todayInSaoPaulo().slice(0, 7));
    assert.deepEqual(netWorthGaps(panel.banks), { investments: ['Banco Alfa'], pots: ['Banco Alfa'] });
  });
});
