// Tabela de decisão: o que fica a pagar, o que está pago, o que só talvez esteja, e o que soma uma vez.
// Na dúvida a conta continua a pagar. Tudo pelo painel de verdade; dados fictícios.
// Cobrança do mês atual sempre no dia 1, que já passou em qualquer dia.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { day, month, shiftMonth, withPanel } from './fakePanel.mjs';
import { totalDoubts } from '../frontend/numbers.ts';

const next = shiftMonth(month, 1);
const past = [5, 4, 3, 2, 1];
const bank = (description, cents, date, category = 'Moradia', backs = past) => async ({ enter }) => {
  for (const back of backs) await enter(day(back, date), description, cents, category);
};
const now = (description, cents, category = 'Moradia') => async ({ enter }) => enter(day(0, 1), description, cents, category);
const typed = (description, cents, date = 5, category = 'Moradia') => async ({ rule }) => rule(description, cents, date, category);
const linked = (description, cents, payee, backs) => async ({ rule, enter }) => {
  const id = await rule(description, cents, 5);
  for (const back of backs) await enter(day(back, 1), payee, cents, 'Moradia', { rule: id });
};

/**
 * now: still to pay this month and the payments said to be maybe it. next: still to pay next month
 * (cents). once: pairs counted once by value and day, said next to the total.
 */
function row(id, title, steps, expected) {
  test(`${id} ${title}`, async () => {
    await withPanel(async (tools) => { for (const step of steps) await step(tools); }, async ({ service }) => {
      const panel = await service.dashboard(month);
      const following = await service.dashboard(next);
      const seen = {
        toPay: panel.toPay,
        maybe: panel.upcoming.flatMap((entry) => entry.maybePaid ? [entry.maybePaid.amount] : []),
        next: following.toPay,
        once: following.together?.length ?? 0,
      };
      assert.deepEqual(seen, { once: 0, ...expected }, JSON.stringify(panel.upcoming.map((e) => [e.description, e.amount])));
      // Whatever is in doubt is said where the total shows.
      if (seen.maybe.length) assert.match(totalDoubts(panel, { income: true }), /talvez já (paga|recebida)/);
      if (seen.once) assert.match(totalDoubts(following), /somada/);
    });
  });
}
const pay = (toPay, next, extra) => ({ toPay, maybe: [], next, ...extra });
const paid = (next, extra) => ({ toPay: 0, maybe: [], next, ...extra });
const maybe = (toPay, amount, next, extra) => ({ toPay, maybe: [amount], next, ...extra });

const rent = 'PIX ENVIADO IMOBILIARIA SOL ALUGUEL';

// ---------- conta achada no banco ----------
row('D1', 'same payee, usual value: paid', [bank(rent, -150000, 10), now(rent, -150000)], paid(150000));
row('D2', 'internet that came dearer, one charge near the day: paid (B1)',
  [bank('BRISANET FIBRA', -9990, 1), now('BRISANET FIBRA', -12990)], paid(9990));
row('D2', 'power with a peak: paid (B1)', [bank('ENEL ENERGIA', -18000, 1), now('ENEL ENERGIA', -36000)], paid(18000));
row('D3', 'rent not paid, a 900 fee to the same agency (N1)', [bank(rent, -150000, 10), now(rent, -90000)], maybe(150000, 90000, 150000));
row('D3', 'tuition not paid, the uniform at the same school (N1)',
  [bank('COLEGIO EXEMPLO', -120000, 10, 'Educação'), now('COLEGIO EXEMPLO', -65000, 'Educação')], maybe(120000, 65000, 120000));
row('D3', 'condo not paid, an extra fee (N1)', [bank('CONDOMINIO JARDIM', -60000, 10), now('CONDOMINIO JARDIM', -35000)], maybe(60000, 35000, 60000));
row('D3', 'rent by Pix not paid, a second Pix to the same person (N1)',
  [bank('PIX ENVIADO JOAO PROPRIETARIO', -150000, 10, 'Transferências'), now('PIX ENVIADO JOAO PROPRIETARIO', -80000, 'Transferências')],
  maybe(150000, 80000, 150000));
row('D3', 'rent raised 40% the first month: maybe', [bank(rent, -150000, 1), now(rent, -210000)], maybe(150000, 210000, 150000));
row('D3', 'rent raised 20% the first month: maybe', [bank(rent, -150000, 1), now(rent, -180000)], maybe(150000, 180000, 150000));
row('D5', 'two internet charges in the month, none usual: maybe',
  [bank('BRISANET FIBRA', -9990, 1), now('BRISANET FIBRA', -17000), now('BRISANET FIBRA', -18000)], maybe(9990, 17000, 9990));
row('D5', 'internet out of the usual and far from the day: maybe',
  [bank('BRISANET FIBRA', -9990, 10), now('BRISANET FIBRA', -17000)], maybe(9990, 17000, 9990));
row('D6', 'a charge under half is not it', [bank(rent, -150000, 10), now(rent, -30000)], pay(150000, 150000));
row('D7', 'the new value a second month: paid, and the next one uses it',
  [bank('CONDOMINIO JARDIM', -60000, 1, 'Moradia', [5, 4, 3, 2]), bank('CONDOMINIO JARDIM', -90000, 1, 'Moradia', [1]), now('CONDOMINIO JARDIM', -90000)],
  paid(90000));
row('D8', 'a subscription that went up 33% stays listed', [bank('NETFLIX.COM', -4490, 1, 'Assinaturas'), now('NETFLIX.COM', -5990, 'Assinaturas')], paid(5990));
row('D8', 'and the month after the raise, outside the category too',
  [bank('APP EXEMPLO', -4490, 1, 'Lazer', [5, 4, 3, 2]), bank('APP EXEMPLO', -5990, 1, 'Lazer', [1]), now('APP EXEMPLO', -5990, 'Lazer')], paid(5990));
row('D9', 'two bills of the same value at one company', [bank('CLARO', -10000, 5), bank('CLARO', -10000, 7)], pay(20000, 20000));
row('D9', 'two bills of close values at one company', [bank('CLARO', -10000, 5), bank('CLARO', -11000, 7)], pay(21000, 21000));
row('D12', 'a monthly purchase on any day is not a bill', [async ({ enter }) => {
  for (const [back, date] of [[4, 7], [3, 24], [2, 13], [1, 18]]) await enter(day(back, date), 'BARBEARIA EXEMPLO', -6000, 'Serviços');
}], pay(0, 0));

// ---------- cadastrada à mão contra o banco ----------
row('C1', 'tied by the bank: paid', [linked('Aluguel', -150000, rent, [4, 3, 2, 1, 0])], paid(150000));
row('C2', 'same word, usual value: paid, counted once',
  [typed('Aluguel', -150000), bank(rent, -158000, 1), now(rent, -158000)], paid(150000));
row('C3', 'same word, value out of range: maybe',
  [typed('Aluguel', -150000), bank(rent, -210000, 1), now(rent, -210000)], maybe(150000, 210000, 150000));
row('C4', 'a utility of the same kind: paid',
  [typed('Luz', -15000, 1), bank('ENEL ENERGIA', -19000, 1), now('ENEL ENERGIA', -19000)], paid(15000));
for (const [kind, name, cents, payee, value, category] of [
  ['C5', 'Aluguel', -150000, 'PIX ENVIADO JOAO PROPRIETARIO', -158000, 'Transferências'],
  ['C5', 'Aluguel', -150000, 'PIX ENVIADO ANA SOUZA', -140000, 'Transferências'],
  ['C5', 'Celular', -8000, 'VIVO', -8300, 'Serviços'],
  ['C5', 'Faculdade', -90000, 'COGNA EDUCACIONAL', -92000, 'Educação'],
  ['C5', 'Financiamento do carro', -120000, 'BV FINANCEIRA', -120000, 'Transporte'],
  ['C5', 'Parcela do carro', -90000, 'BANCO EXEMPLO FINANCIAMENTO', -90500, 'Sem categoria'],
  ['C6', 'Internet', -9990, 'VIVO', -11990, 'Moradia'],
  ['C7', 'Aluguel', -150000, 'PIX ENVIADO JOAO PROPRIETARIO', -168000, 'Transferências'],
]) {
  row(kind, `"${name}" and ${payee}: maybe, counted once and said`,
    [typed(name, cents), bank(payee, value, 1, category), now(payee, value, category)],
    maybe(-cents, -value, -cents, { once: 1 }));
  row(kind, `"${name}" and ${payee}, not paid this month: still once`,
    [typed(name, cents), bank(payee, value, 10, category)], pay(-cents, -cents, { once: 1 }));
}
row('C8', 'a utility and a Pix to a person are two (N2)',
  [typed('Internet', -10000), bank('PIX ENVIADO CARLOS PROFESSOR', -10000, 1, 'Transferências'), now('PIX ENVIADO CARLOS PROFESSOR', -10000, 'Transferências')],
  pay(10000, 20000));
row('C9', 'a bill already tied to a payee takes no other (N2)',
  [linked('Aluguel', -150000, rent, past), bank('PIX ENVIADO MARIA LIMA', -145000, 1, 'Transferências'), now('PIX ENVIADO MARIA LIMA', -145000, 'Transferências')],
  pay(150000, 295000));
for (const [name, cents, payee, value, category] of [
  ['Seguro do carro', -20000, 'SEGURO DE VIDA EXEMPLO', -18000, 'Outros'],
  ['Escola João', -100000, 'CURSO DE INGLES EXEMPLO', -95000, 'Educação'],
  ['Condomínio', -60000, 'IMOBILIARIA CENTRAL ALUGUEL', -60000, 'Moradia'],
  ['Luz', -18000, 'CAGECE SANEAMENTO', -17500, 'Moradia'],
  ['Diarista', -10000, 'BRISANET FIBRA', -9990, 'Moradia'],
  ['Diarista', -10000, 'CAGECE SANEAMENTO', -10000, 'Moradia'],
  ['Aula de violão', -20000, 'STUDIO CORPO', -23000, 'Sem categoria'],
]) {
  row('C10', `"${name}" and ${payee} are two (N3)`,
    [typed(name, cents), bank(payee, value, 1, category), now(payee, value, category)], pay(-cents, -cents - value));
}
row('C11', 'same name, very different value: two (N3)',
  [typed('Condomínio', -60000), bank('TAXA CONDOMINIO JARDIM', -32000, 1), now('TAXA CONDOMINIO JARDIM', -32000)], pay(60000, 92000));
row('C12', 'one payment to someone else never pays it',
  [typed('Aluguel', -150000), now('PIX ENVIADO ZE DA SILVA', -150000, 'Transferências')], pay(150000, 150000));
row('C14', 'one payment that names it is only maybe',
  [typed('Aluguel', -150000), now('PIX ENVIADO ALUGUEL APTO', -150000)], maybe(150000, 150000, 150000));
row('A5', 'salary not in yet, another credit from the employer',
  [bank('TED RECEBIDA EMPRESA EXEMPLO SALARIO', 400000, 10, 'Salário'), now('TED RECEBIDA EMPRESA EXEMPLO SALARIO', 260000, 'Salário')],
  maybe(0, 260000, 0));

test('a month that ended with a limit carried from before does not show a calculated one', async () => {
  await withPanel(async ({ enter, budget }) => {
    for (const back of [6, 5, 4, 3, 2, 1]) await enter(day(back, 1), 'MERCADO EXEMPLO', -100000, 'Mercado');
    await budget(2, 300000);
  }, async ({ service }) => {
    const gone = await service.dashboard(shiftMonth(month, -1));
    assert.deepEqual([gone.budget, gone.budgetSource], [0, { kind: 'unrecorded' }]);
    assert.equal((await service.dashboard(month)).budget, 300000);
  });
});
