// O painel de verdade diz o que falta no patrimônio: banco que não manda investimentos e dinheiro em cofrinho.
// Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays } from '../date.ts';
import { netWorthGaps } from '../netWorth.ts';
import { todayInSaoPaulo, withPanel } from './fakePanel.mjs';

/**
 * O que o painel diz que falta com um banco nesse estado de investimentos e esses movimentos de
 * cofrinho (`[dias atrás, centavos na conta]`: negativo guarda, positivo retira).
 */
async function gaps(status, moves, { invested = 0 } = {}) {
  let found;
  await withPanel(async ({ mock, account, owner }) => {
    await mock.query(`insert into public.pluggy_items(user_id, item_id, connector_name, investments_status)
      values ($1, 'item-alfa', 'Banco Alfa', $2)`, [owner, status]);
    await mock.query(`insert into public.pluggy_accounts(user_id, item_id, pluggy_account_id, account_id)
      values ($1, 'item-alfa', 'pa-alfa', $2)`, [owner, account]);
    if (invested) await mock.query(`insert into public.investments(user_id, name, value_cents, as_of, pluggy_item_id)
      values ($1, 'Título fictício', $2, $3, 'item-alfa')`, [owner, invested, todayInSaoPaulo()]);
    for (const [back, cents] of moves) {
      await mock.query(`insert into public.transactions(user_id, account_id, occurred_on, description, amount_cents, kind, category, source)
        values ($1, $2, $3, $4, $5, 'transfer', 'Cofrinho', 'pluggy')`,
      [owner, account, addDays(todayInSaoPaulo(), -back), cents < 0 ? 'Dinheiro reservado Viagem' : 'Dinheiro retirado Viagem', cents]);
    }
  }, async ({ service }) => {
    const panel = await service.dashboard(todayInSaoPaulo().slice(0, 7));
    assert.equal(panel.invested, invested);
    found = netWorthGaps(panel.banks);
  });
  return found;
}

const nothing = { investments: [], pots: [], old: [] };
const both = { investments: ['Banco Alfa'], pots: ['Banco Alfa'], old: [] };

test('the panel tells which bank brings no investments and which keeps money in savings pots', async () => {
  assert.deepEqual(await gaps('reconnect', [[0, -5000]]), both);
});

test('one failed read of the investments, with the whole portfolio still in the total, is not a gap', async () => {
  assert.deepEqual(await gaps('error', [], { invested: 250000 }), nothing);
});

test('a savings pot that was emptied again is not a gap', async () => {
  assert.deepEqual(await gaps('none', [[10, -10000], [3, 10000]]), nothing);
});

test('money left in a savings pot long ago is still said, together with the investments that do not come', async () => {
  assert.deepEqual(await gaps('reconnect', [[120, -5000], [1, 2000]]), both);
  assert.deepEqual(await gaps('error', [[120, -5000]]), { investments: [], pots: ['Banco Alfa'], old: [] });
});
