// Tabela de decisão: o que fica a pagar, o que está pago, o que só talvez esteja, e o que soma uma vez.
// Na dúvida a conta continua a pagar. Tudo pelo painel de verdade; dados fictícios.
// Cobrança do mês atual sempre no dia 1, que já passou em qualquer dia.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { day, month, shiftMonth, withPanel } from './fakePanel.mjs';
import { totalDoubts } from '../frontend/numbers.ts';
import { recurringGroups } from '../frontend/commitments.ts';

const { financialSummary } = await import('../frontend/purchase.ts');
const reais = (cents) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);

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

// ---------- salário: cadastrado contra o banco (receita prevista do mês atual e do seguinte) ----------
function income(id, title, steps, expected, rewrite) {
  test(`${id} ${title}`, async () => {
    await withPanel(async (tools) => { for (const step of steps) await step(tools); }, async ({ service }) => {
      const panel = await service.dashboard(month);
      // Every screen with the number: what rows show as pending is what balance, lists and Nix add.
      const sum = (values) => values.reduce((total, value) => total + value, 0);
      const pending = sum(panel.upcoming.filter((entry) => entry.kind === 'income').map((entry) => entry.amount));
      assert.equal(panel.expectedIncome, panel.received + pending, 'total');
      assert.equal(panel.projectedSurplus, panel.expectedIncome - panel.expenses - panel.toPay, 'saldo previsto');
      assert.equal(sum(recurringGroups(panel, month).income.map((item) => item.pending?.amount ?? 0)), pending, 'receitas fixas');
      assert.ok(financialSummary(panel).includes(`de ${reais(expected.now)} esperados`), 'Nix');
      const seen = {
        now: panel.expectedIncome,
        maybe: panel.upcoming.flatMap((entry) => entry.maybePaid ? [entry.maybePaid.amount] : []),
        next: (await service.dashboard(next)).expectedIncome,
      };
      assert.deepEqual(seen, { maybe: [], ...expected }, JSON.stringify(panel.upcoming.map((e) => [e.description, e.amount])));
      if (seen.maybe.length) assert.match(totalDoubts(panel, { income: true }), /talvez já recebida: entra só o que falta/);
    }, rewrite);
  });
}
const wage = 'SALARIO EMPRESA EXEMPLO';
const salary = (cents) => typed('Salário', cents, 5, 'Salário');
const inParts = (first, second) => [bank(wage, first, 5, 'Salário'), now(wage, first, 'Salário'), bank(wage, second, 20, 'Salário')];
income('C15', 'salary typed whole, paid in two parts (3000 + 2000)', [salary(500000), ...inParts(300000, 200000)],
  { now: 500000, next: 500000 });
income('C15', 'salary typed whole, paid in two equal halves', [salary(500000), ...inParts(250000, 250000)],
  { now: 500000, next: 500000 });
income('C15', 'salary typed whole, an advance of a fifth and the rest', [salary(500000), ...inParts(400000, 100000)],
  { now: 500000, next: 500000 });
income('C16', 'typed gross 6000, the bank brings 4000, not in yet this month',
  [salary(600000), bank(wage, 400000, 10, 'Salário')], { now: 600000, next: 600000 });
// Said as "maybe received", and only what is left counts: 4000 + 2000.
income('C16', 'typed gross 6000, the 4000 came in this month',
  [salary(600000), bank(wage, 400000, 1, 'Salário'), now(wage, 400000, 'Salário')], { now: 600000, maybe: [400000], next: 600000 });
income('C17', 'two employers: the typed one and another are two incomes',
  [salary(500000), bank(wage, 500000, 1, 'Salário'), now(wage, 500000, 'Salário'),
    bank('SALARIO ESCOLA EXEMPLO', 150000, 1, 'Salário'), now('SALARIO ESCOLA EXEMPLO', 150000, 'Salário')],
  { now: 650000, next: 650000 });
income('C17', 'the main pay is not at the bank and a much smaller one is: still two',
  [salary(500000), bank('SALARIO ESCOLA EXEMPLO', 150000, 10, 'Salário')], { now: 650000, next: 650000 });

// ---------- conta de valor variável: outra cobrança menor, e o pagamento verdadeiro ----------
const varying = (description, values, category) => async ({ enter }) => {
  for (const [index, cents] of values.entries()) await enter(day(values.length - index, 10), description, cents, category);
};
const condo = varying('CONDOMINIO JARDIM', [-60000, -78000, -65000, -82000, -61000], 'Moradia');
const lease = varying(rent, [-150000, -182000, -155000, -190000, -151000], 'Moradia');
const school = varying('COLEGIO EXEMPLO', [-120000, -146000, -121000, -150000, -122000], 'Educação');
row('D14', 'varying condo not paid, an extra fee: stays to pay', [condo, now('CONDOMINIO JARDIM', -42000)], maybe(61000, 42000, 61000));
row('D14', 'varying rent not paid, a fee to the same agency', [lease, now(rent, -95000)], maybe(151000, 95000, 151000));
row('D14', 'varying tuition not paid, the uniform', [school, now('COLEGIO EXEMPLO', -80000, 'Educação')], maybe(122000, 80000, 122000));
row('D15', 'varying condo paid in the usual range', [condo, now('CONDOMINIO JARDIM', -70000)], paid(70000));
row('D15', 'varying rent paid in the usual range', [lease, now(rent, -160000)], paid(160000));
row('D15', 'varying tuition paid in the usual range', [school, now('COLEGIO EXEMPLO', -130000, 'Educação')], paid(130000));
// The forecast is the median of the last three charges, the doubtful one among them.
row('D16', 'varying condo paid out of the usual: only maybe', [condo, now('CONDOMINIO JARDIM', -80000)], maybe(80000, 80000, 80000));
row('D16', 'varying rent paid out of the usual: only maybe', [lease, now(rent, -195000)], maybe(190000, 195000, 190000));
row('D16', 'varying tuition paid out of the usual: only maybe',
  [school, now('COLEGIO EXEMPLO', -155000, 'Educação')], maybe(150000, 155000, 150000));
const variablePay = varying(wage, [400000, 520000, 410000, 600000, 430000], 'Salário');
income('D14', 'varying salary not in yet, a refund from the employer: still to receive',
  [variablePay, now(wage, 290000, 'Salário')], { now: 430000, maybe: [290000], next: 430000 });
income('D15', 'varying salary in, in the usual range: received', [variablePay, now(wage, 450000, 'Salário')],
  { now: 450000, next: 450000 });
income('D16', 'varying salary in, out of the usual: only maybe', [variablePay, now(wage, 620000, 'Salário')],
  { now: 620000, maybe: [620000], next: 600000 });

// ---------- receita em dúvida: o mês nunca soma mais do que pode entrar ----------
income('R1', 'typed 6000, 6200 came: nothing left', [salary(600000), bank(wage, 620000, 1, 'Salário'), now(wage, 620000, 'Salário')],
  { now: 620000, next: 600000 });
income('R2', 'typed 4300, a refund of 2900 and no history: 1400 left',
  [salary(430000), now(wage, 290000, 'Salário')], { now: 430000, maybe: [290000], next: 430000 });
// Two fixed days, so the history splits them; both current ones are already past on day 1.
const halves = [bank(wage, 300000, 4, 'Salário'), bank(wage, 200000, 10, 'Salário')];
for (const [label, came] of [['both came', [300000, 200000]], ['only the larger came', [300000]],
  ['only the smaller came', [200000]], ['none came', []]]) {
  // The 2000 alone on day 1 is nearer the other part's day: said as "maybe", and still counted once.
  income('R3', `typed 5000 paid in 3000 + 2000, ${label}`,
    [salary(500000), ...halves, ...came.map((cents) => now(wage, cents, 'Salário'))],
    { now: 500000, next: 500000, ...(label === 'only the smaller came' && { maybe: [200000] }) });
}
income('R4', 'first month at a job, 3000 + 2000 and no history',
  [salary(500000), now(wage, 300000, 'Salário'), now(wage, 200000, 'Salário')], { now: 500000, maybe: [500000], next: 500000 });
income('R4', 'first month at a job, only the 2000 came', [salary(500000), now(wage, 200000, 'Salário')],
  { now: 500000, maybe: [200000], next: 500000 });
income('R5', 'one receipt takes from one expected income only',
  [salary(600000), typed('Salário extra', 500000, 5, 'Salário'), now(wage, 400000, 'Salário')],
  { now: 1100000, maybe: [400000], next: 1100000 });
income('R6', 'other income than pay: only what is left',
  [typed('Aluguel do quarto', 150000, 5, 'Receitas'), now('PIX RECEBIDO ALUGUEL QUARTO', 100000, 'Receitas')],
  { now: 150000, maybe: [100000], next: 150000 });

// The app's own question ("Parece recebida") is doubt too; the fake database can't join it.
let questioned;
/** The bank matches the panel reads, newest first as the query orders them. */
const answers = (...rows) => (target, request, answer) => (target.pathname === '/rest/v1/bank_matches' && request.method === 'GET'
  ? Response.json(rows.map(([status, cents], index) => ({ id: `pergunta-${index}`, kind: 'recurrence', status,
    transaction_id: `lancamento-${index}`, card_id: null, recurring_rule_id: questioned, month: `${month}-01`, reason: 'name',
    confirmed_at: null, created_at: `${month}-01T12:00:00Z`,
    transactions: { occurred_on: day(0, 1), description: wage, amount_cents: cents, account_id: 'conta' } })))
  : answer());
const paidSalary = (...came) => [async ({ rule, enter }) => {
  questioned = await rule('Salário', 600000, 5, 'Salário');
  for (const cents of came) await enter(day(0, 1), wage, cents, 'Salário');
}];
income('R7', 'a receipt the app is asking about is not added again', paidSalary(450000),
  { now: 600000, next: 600000 }, answers(['suggested', 450000]));
income('R8', 'a piece of pay being asked about and another one beside it', paidSalary(450000, 150000),
  { now: 600000, next: 600000 }, answers(['suggested', 450000]));
income('R9', 'an older "not this one" does not undo the open question', paidSalary(450000),
  { now: 600000, next: 600000 }, answers(['suggested', 450000], ['rejected', 300000]));
// What the user said is not the salary counts apart; the rest of the pay still takes from it.
income('R10', 'after "not this one", another receipt takes from the expected', paidSalary(450000, 150000),
  { now: 1050000, maybe: [150000], next: 600000 }, answers(['rejected', 450000]));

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
