// A pergunta do app ("Parece paga/recebida") contra o valor em dúvida: conta e receita, em cada resposta.
// As perguntas e respostas são as do SQL de verdade (match_bank_data, accept_bank_match, reject_bank_match).
// Conta não paga nunca aparece paga; receita nunca passa do previsto ou do recebido. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { day, joinedMatches, month, withPanel } from './fakePanel.mjs';
import { owner } from '../../supabase/mockRest.mjs';
import * as commitments from '../frontend/commitments.ts';

const { recurringGroups } = commitments;
const dueSoon = commitments.dueSoon ?? ((upcoming) => upcoming);

const rent = 'PIX ENVIADO IMOBILIARIA SOL ALUGUEL';
const wage = 'SALARIO EMPRESA EXEMPLO';
const past = [5, 4, 3, 2, 1];
/** Every past month on `date`, and this month on day 1, which has always gone by. */
const monthly = (description, cents, category, date = 1, current = cents) => async ({ enter }) => {
  for (const back of past) await enter(day(back, date), description, cents, category);
  if (current) await enter(day(0, 1), description, current, category);
};
const once = (description, cents, category) => async ({ enter }) => enter(day(0, 1), description, cents, category);

const ask = (mock) => mock.query('select public.match_bank_data($1)', [owner]);
const matches = (mock) => mock.query('select id, status from public.bank_matches where month = $1', [`${month}-01`]);
const each = async (mock, status, name) => {
  const found = (await matches(mock)).filter((row) => row.status === status);
  assert.ok(found.length, `no "${status}" to answer`);
  for (const { id } of found) await mock.query(`select public.${name}($1)`, [id]);
};
const answersTo = {
  'no question': async () => {},
  open: ask,
  accepted: async (mock) => { await ask(mock); await each(mock, 'suggested', 'accept_bank_match'); await ask(mock); },
  refused: async (mock) => { await ask(mock); await each(mock, 'suggested', 'reject_bank_match'); await ask(mock); },
  undone: async (mock) => {
    await ask(mock);
    await each(mock, 'suggested', 'accept_bank_match');
    await each(mock, 'applied', 'reject_bank_match');
    await ask(mock);
  },
  'undone after the app tied it by itself': async (mock) => { await ask(mock); await each(mock, 'applied', 'reject_bank_match'); await ask(mock); },
};
const statusOf = { 'no question': [], open: ['suggested'], accepted: ['applied'] };

/** `cells`: what is to pay (bill) or the month's income (income), by answer. */
function matrix(title, { name, cents, category, steps }, cells) {
  for (const [answer, expected] of Object.entries(cells)) {
    test(`${title}, ${answer}: ${expected / 100}`, async () => {
      await withPanel(async (tools) => {
        await tools.rule(name, cents, 5, category);
        for (const step of steps) await step(tools);
        await answersTo[answer](tools.mock);
        assert.deepEqual((await matches(tools.mock)).map((row) => row.status), statusOf[answer] ?? ['rejected'], 'question');
      }, async ({ service }) => {
        const panel = await service.dashboard(month);
        assert.equal(cents < 0 ? panel.toPay : panel.expectedIncome, expected);
        const { fixed, income } = recurringGroups(panel, month);
        const item = [...fixed, ...income].find(({ rule }) => rule.description === name);
        assert.ok(item, 'still in the list of fixed ones');
        // The row says "Pago neste mês" when nothing is pending.
        if (cents < 0) assert.equal(Math.abs(item.pending?.amount ?? 0), expected, 'row');
        else assert.equal(panel.received + panel.upcoming.reduce((sum, entry) => sum + entry.amount, 0), expected, 'rows');
        assert.ok(dueSoon(panel.upcoming).every((entry) => entry.amount), 'nothing at R$ 0,00 in the next due dates');
      }, joinedMatches);
    });
  }
}

// ---------- conta ----------
const aluguel = { name: 'Aluguel', cents: -150000, category: 'Moradia' };
matrix('bill 1500, the bank shows 1700 every month', { ...aluguel, steps: [monthly(rent, -170000, 'Moradia')] },
  { 'no question': 0, open: 150000, accepted: 0, refused: 150000, undone: 150000 });
matrix('bill 1500, the same value every month', { ...aluguel, steps: [monthly(rent, -150000, 'Moradia')] },
  { 'no question': 0, 'undone after the app tied it by itself': 150000 });
matrix('bill 1500, one payment of 1700 and no history', { ...aluguel, steps: [once(rent, -170000, 'Moradia')] },
  { 'no question': 150000, open: 150000, accepted: 0, refused: 150000, undone: 150000 });
matrix('condo 600 not paid, another condo of 680 every month',
  { name: 'Condomínio praia', cents: -60000, category: 'Moradia', steps: [monthly('CONDOMINIO JARDIM', -68000, 'Moradia')] },
  { open: 60000, refused: 60000, undone: 60000 });

// ---------- receita ----------
const salary = (cents) => ({ name: 'Salário', cents, category: 'Salário' });
const pay = (cents, date, current) => monthly(wage, cents, 'Salário', date, current);
for (const [larger, smaller] of [[400000, 100000], [350000, 150000]]) {
  matrix(`salary 5000 in ${larger / 100} + ${smaller / 100}, both came`,
    { ...salary(500000), steps: [pay(larger, 4), pay(smaller, 10)] },
    { 'no question': 500000, open: 500000, accepted: 500000, refused: 500000, undone: 500000 });
}
matrix('salary 5000 in 4000 + 1000, only the 4000 came', { ...salary(500000), steps: [pay(400000, 4), pay(100000, 10, 0)] },
  { 'no question': 500000, open: 500000 });
matrix('salary 5000 in 3500 + 1500, this month 4000 + 1500', { ...salary(500000), steps: [pay(350000, 4, 400000), pay(150000, 10)] },
  { 'no question': 550000, open: 550000 });
// "Not this one": the 4500 is other money, and the whole salary is still to come.
matrix('salary 6000, the bank brings 4500 every month', { ...salary(600000), steps: [pay(450000)] },
  { 'no question': 600000, open: 600000, accepted: 450000, refused: 1050000, undone: 1050000 });
matrix('salary 6000, 6200 came', { ...salary(600000), steps: [once(wage, 620000, 'Salário')] },
  { 'no question': 620000, 'undone after the app tied it by itself': 1220000 });
matrix('other income 1000, 1200 came', { name: 'Aluguel do quarto', cents: 100000, category: 'Receitas',
  steps: [once('PIX RECEBIDO ALUGUEL QUARTO', 120000, 'Receitas')] },
{ 'no question': 120000, open: 120000, accepted: 120000, refused: 220000, undone: 220000 });

test('an income with nothing left is out of the next due dates and stays in the fixed ones', async () => {
  await withPanel(async ({ rule, enter }) => {
    await rule('Salário', 500000, 5, 'Salário');
    await rule('Aluguel', -150000, 5);
    await enter(day(0, 1), wage, 620000, 'Salário');
  }, async ({ service }) => {
    const panel = await service.dashboard(month);
    assert.deepEqual(dueSoon(panel.upcoming).map((entry) => entry.description), ['Aluguel']);
    assert.equal(recurringGroups(panel, month).income[0].pending.amount, 0);
  });
});
