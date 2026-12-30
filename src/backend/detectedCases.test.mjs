// Casos em que a tela mostrava dinheiro errado, cada um pelo painel de verdade. Dados fictícios.
// Dia 1 = já passou em qualquer dia do mês; dia 28 sem pagamento no mês = ainda previsto.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { day, month, shiftMonth, withPanel } from './fakePanel.mjs';
import { detectSeries } from '../detected.ts';
import { listedSubscriptions, recurringGroups } from '../frontend/commitments.ts';

const next = shiftMonth(month, 1);
const names = (panel) => panel.recurrences.map((rule) => rule.description).sort();
const planned = (panel) => panel.upcoming.map((entry) => [entry.description, entry.amount]).sort();
const values = (panel) => panel.recurrences.map((rule) => rule.amount).sort((a, b) => a - b);

/** Monthly bank charges: \`backs\` months ago, on \`date\`. */
const paid = async (enter, backs, date, description, cents, category = 'Moradia') => {
  for (const back of backs) await enter(day(back, date), description, cents, category);
};
const before = [4, 3, 2, 1];

test('a bill that came dearer this month is paid, not paid and still to pay', async () => {
  await withPanel(async ({ enter }) => {
    await paid(enter, before, 1, 'BRISANET FIBRA', -9990);
    await enter(day(0, 1), 'BRISANET FIBRA', -12990, 'Moradia');
    for (const [back, value] of [[5, 18000], [4, 23000], [3, 17500], [2, 20000], [1, 15000], [0, 36000]]) await enter(day(back, 1), 'ENEL ENERGIA', -value, 'Moradia');
  }, async ({ service }) => {
    const panel = await service.dashboard(month);
    assert.equal(panel.toPay, 0);
    assert.deepEqual(planned(panel), []);
    assert.deepEqual(values(panel), [-36000, -12990]);
    // The new price is only the forecast after it repeats or for the month it was paid in.
    assert.equal((await service.dashboard(next)).upcoming.length, 2);
  });
});

/**
 * Typed by hand against what the bank shows. total: how many times the month's money is expected.
 * note: counted once by value and day, and said on the screen.
 */
const table = [
  // [typed, typed cents, typed day, bank description, bank cents, bank day, category, expected, note]
  ['Aluguel', -150000, 28, 'PIX ENVIADO JOAO PROPRIETARIO', -158000, 28, 'Moradia', 'once', true],
  ['Aluguel', -150000, 28, 'IMOBILIARIA SOL ALUGUEL', -158000, 27, 'Moradia', 'once', false],
  ['Luz', -15000, 28, 'ENEL ENERGIA', -19000, 28, 'Moradia', 'once', false],
  ['Celular', -8000, 28, 'VIVO', -8300, 28, 'Serviços', 'once', true],
  ['Faculdade', -90000, 28, 'COGNA EDUCACIONAL', -92000, 28, 'Educação', 'once', true],
  ['Financiamento do carro', -120000, 28, 'BV FINANCEIRA', -120000, 28, 'Transporte', 'once', true],
  ['Parcela do carro', -90000, 28, 'BANCO EXEMPLO FINANCIAMENTO', -90500, 28, 'Sem categoria', 'once', true],
  ['Condomínio', -60000, 28, 'IMOBILIARIA CENTRAL ALUGUEL', -65000, 28, 'Moradia', 'twice', false],
  ['Luz', -18000, 28, 'CAGECE SANEAMENTO', -17500, 28, 'Moradia', 'twice', false],
  ['Diarista', -10000, 28, 'BRISANET FIBRA', -9990, 28, 'Moradia', 'twice', false],
  ['Diarista', -10000, 28, 'CAGECE SANEAMENTO', -10000, 28, 'Moradia', 'twice', false],
  ['Aula de violão', -20000, 28, 'STUDIO CORPO', -23000, 28, 'Sem categoria', 'twice', false],
];

for (const [typed, typedCents, typedDay, bank, bankCents, bankDay, category, expected, note] of table) {
  test(`typed "${typed}" and bank "${bank}" are counted ${expected}${note ? ', and it is said' : ''}`, async () => {
    await withPanel(async ({ enter, rule }) => {
      await rule(typed, typedCents, typedDay);
      await paid(enter, before, bankDay, bank, bankCents, category);
    }, async ({ service }) => {
      const panel = await service.dashboard(next);
      assert.equal(panel.upcoming.length, expected === 'once' ? 1 : 2, JSON.stringify(planned(panel)));
      assert.equal(panel.toPay, expected === 'once' ? -typedCents : -typedCents - bankCents);
      assert.equal(panel.together?.length ?? 0, note ? 1 : 0);
    });
  });
}

test('a typed bill the bank already shows as paid this month is not expected again', async () => {
  await withPanel(async ({ enter, rule }) => {
    await rule('Aluguel', -150000, 1);
    // A payee the name does not point to is only "maybe" (detectedDecisions, C5).
    await paid(enter, [...before, 0], 1, 'PIX ENVIADO IMOBILIARIA SOL ALUGUEL', -158000);
  }, async ({ service }) => {
    const panel = await service.dashboard(month);
    assert.equal(panel.toPay, 0);
    assert.deepEqual(planned(panel), []);
    assert.equal(panel.expenses, 158000);
    assert.equal(recurringGroups(panel, month).fixed[0].pending, undefined, 'the row reads as paid');
    assert.equal((await service.dashboard(next)).toPay, 150000);
  });
});

test('"they are two bills" counts both, without typing anything', async () => {
  await withPanel(async ({ enter, rule }) => {
    await rule('Celular', -8000, 28);
    await paid(enter, before, 28, 'VIVO', -8300, 'Serviços');
  }, async ({ service }) => {
    const [pair] = (await service.dashboard(next)).together;
    assert.equal(pair.ruleName, 'Celular');
    await service.subscriptions.decide(`separada:${pair.key}`, 'confirmed');
    const panel = await service.dashboard(next);
    assert.equal(panel.toPay, 16300);
    assert.deepEqual(panel.together, []);
  });
});

test('one typed bill takes one found bill, not every one like it', async () => {
  await withPanel(async ({ enter, rule }) => {
    await rule('Internet', -10000, 28);
    await paid(enter, before, 28, 'BRISANET FIBRA', -9990);
    await paid(enter, before, 28, 'UNIFIQUE INTERNET', -9000);
  }, async ({ service }) => {
    assert.equal((await service.dashboard(next)).upcoming.length, 2);
  });
});

test('a typed or installment entry of the month only covers a bill the names point to', async () => {
  await withPanel(async ({ enter, mock, account, owner }) => {
    await paid(enter, before, 28, 'BRISANET FIBRA', -9990);
    await paid(enter, before, 28, 'IMOBILIARIA CENTRAL ALUGUEL', -65000);
    await enter(day(0, 1), 'Presente', -65000, 'Compras', { source: 'manual' });
    await mock.query(`insert into public.transactions (user_id, account_id, occurred_on, description, amount_cents, kind, category, source, installment_number, installment_count)
      values ($1, $2, $3, 'LOJA DE MOVEIS 3/10', -10000, 'expense', 'Compras', 'csv', 3, 10)`, [owner, account, day(0, 1)]);
  }, async ({ service }) => {
    const panel = await service.dashboard(month);
    assert.equal(panel.upcoming.filter((entry) => entry.recurrenceId).length, 2, JSON.stringify(planned(panel)));
  });
});

test('a Pix linked to a typed bill does not take the other Pix away', async () => {
  const pix = 'Transferência enviada pelo Pix - ';
  await withPanel(async ({ enter, rule }) => {
    await paid(enter, before, 28, `${pix}IMOBILIARIA SOL aluguel`, -150000);
    const diarista = await rule('Diarista', -12000, 1);
    await enter(day(0, 1), `${pix}Maria Diarista`, -12000, 'Outros', { rule: diarista });
  }, async ({ service }) => {
    const panel = await service.dashboard(month);
    assert.equal(panel.toPay, 150000);
    assert.equal(panel.recurrences.filter((rule) => rule.detected).length, 1);
  });
});

test('subscriptions of carriers, insurance and "desktop" stay listed on both screens', async () => {
  const services = ['CLARO TV MAIS', 'VIVO PLAY', 'DOCKER DESKTOP', 'PORTO SEGURO CELULAR', 'NETFLIX.COM'];
  await withPanel(async ({ enter }) => {
    for (const [index, name] of services.entries()) await paid(enter, [...before.slice(1), 0], 1, name, -(3990 + index * 700), 'Assinaturas');
  }, async ({ service }) => {
    const panel = await service.dashboard(month);
    const found = await service.subscriptions.list();
    const listed = listedSubscriptions(found, [], panel.countedSubscriptions, month);
    assert.equal(listed.found.length, services.length);
    assert.equal(recurringGroups(panel, month).subscriptions.length, services.length);
    // What the detection is based on: the last charges, not only the last one.
    assert.deepEqual(listed.found[0].recent.map((charge) => charge.date), [day(0, 1), day(1, 1), day(2, 1)]);
  });
});

test('a utility the bank files under "Assinaturas" is still listed, as a bill', async () => {
  await withPanel(async ({ enter }) => {
    await paid(enter, before, 28, 'BRISANET FIBRA', -9990, 'Assinaturas');
  }, async ({ service }) => {
    const panel = await service.dashboard(next);
    assert.deepEqual(panel.recurrences.map((rule) => [rule.category, rule.amount]), [['Moradia', -9990]]);
  });
});

test('outside "Assinaturas" it takes three charges to count by itself', async () => {
  await withPanel(async ({ enter }) => {
    await paid(enter, [2, 1], 28, 'LOJA AURORA PRESENTES', -15000, 'Compras');
    await paid(enter, [2, 1], 28, 'APP EXEMPLO', -2990, 'Assinaturas');
    await paid(enter, [3, 2, 1], 28, 'CLUBE DO LIVRO EXEMPLO', -4990, 'Lazer');
  }, async ({ service }) => {
    assert.deepEqual(names(await service.dashboard(next)), ['APP EXEMPLO', 'CLUBE DO LIVRO EXEMPLO'].map((name) => name[0] + name.slice(1).toLowerCase()));
  });
});

test('two bills at the same company are both listed', async () => {
  await withPanel(async ({ enter }) => {
    await paid(enter, before, 28, 'CLARO', -6000);
    await paid(enter, before, 27, 'CLARO', -10000);
  }, async ({ service }) => {
    assert.deepEqual(values(await service.dashboard(next)), [-10000, -6000]);
  });
});

test('a bill paid late for some months and back on the day does not vanish', async () => {
  await withPanel(async ({ enter }) => {
    await paid(enter, [8, 7, 6, 5, 4], 10, 'PIX ENVIADO IMOBILIARIA ALUGUEL', -150000);
    await paid(enter, [3, 2, 1], 20, 'PIX ENVIADO IMOBILIARIA ALUGUEL', -150000);
    await enter(day(0, 10), 'PIX ENVIADO IMOBILIARIA ALUGUEL', -150000, 'Moradia');
  }, async ({ service }) => {
    assert.equal((await service.dashboard(next)).toPay, 150000);
  });
});

test('"not a fixed income" leaves out only the part that was tapped', async () => {
  await withPanel(async ({ enter }) => {
    await paid(enter, before, 5, 'TED EMPRESA EXEMPLO', 312000, 'Salário');
    await paid(enter, before, 20, 'TED EMPRESA EXEMPLO', 208000, 'Salário');
  }, async ({ service }) => {
    let panel = await service.dashboard(next);
    assert.deepEqual(values(panel), [208000, 312000]);
    await service.subscriptions.decide(panel.recurrences.find((rule) => rule.amount === 208000).detected.key, 'ignored');
    panel = await service.dashboard(next);
    assert.deepEqual(values(panel), [312000]);
    assert.equal(panel.dismissedBills.length, 1);
  });
});

test('a typed entry of today does not make a silent bank look up to date', async () => {
  await withPanel(async ({ enter }) => {
    await paid(enter, [5, 4, 3, 2], 1, 'BRISANET FIBRA', -9990);
    await enter(day(0, 1), 'Lembrete', -100, 'Outros', { source: 'manual' });
  }, async ({ service }) => {
    // The bank's last word was two months ago: nothing says the bill stopped.
    assert.deepEqual(values(await service.dashboard(next)), [-9990]);
  });
});

const spent = async (enter) => {
  for (const back of [6, 5, 4, 3, 2, 1]) await enter(day(back, 1), 'MERCADO EXEMPLO', -100000, 'Mercado');
};

test('the limit can be taken out, and editing an old month leaves the gone ones alone', async () => {
  await withPanel(async ({ enter, budget }) => {
    await spent(enter);
    await budget(3, 300000);
  }, async ({ service }) => {
    const gone = shiftMonth(month, -1);
    assert.equal((await service.dashboard(month)).budget, 300000);
    const was = await service.dashboard(gone);
    await service.mutate({ type: 'saveBudget', month: shiftMonth(month, -3), amount: 500000 });
    assert.equal((await service.dashboard(gone)).budget, was.budget, 'a month already gone');
    await service.mutate({ type: 'saveBudget', month, amount: 0 });
    const panel = await service.dashboard(month);
    assert.deepEqual([panel.budget, panel.budgetSource], [0, { kind: 'removed', month }]);
    assert.deepEqual((await service.dashboard(next)).budgetSource, { kind: 'removed', month });
  });
});

test('a budget that could not be read is said, not replaced by a calculated number', async () => {
  await withPanel(async ({ enter, budget }) => {
    await spent(enter);
    await budget(1, 300000);
  }, async ({ service }) => {
    const panel = await service.dashboard(month);
    assert.equal(panel.budget, 0);
    assert.ok(panel.failedParts.includes('budget'));
  }, (target, request, answer) => target.pathname.endsWith('/monthly_budgets') && request.method === 'GET'
    ? Response.json({ message: 'falha simulada' }, { status: 500 }) : answer());
});

test('a server that answers fewer rows than asked does not cut the history in silence', async () => {
  const cap = 500;
  let reads = 0;
  await withPanel(async ({ mock, account, owner }) => {
    await mock.query(`insert into public.transactions (user_id, account_id, occurred_on, description, amount_cents, kind, category, source)
      select $1, $2, $3::date, 'COMPRA ' || n, -100, 'expense', 'Compras', 'csv' from generate_series(1, 700) n`, [owner, account, day(1, 1)]);
    // Older than the 700 above: only the second page brings them.
    for (const back of [5, 4, 3, 2]) await mock.query(`insert into public.transactions (user_id, account_id, occurred_on, description, amount_cents, kind, category, source)
      values ($1, $2, $3, 'BRISANET FIBRA', -9990, 'expense', 'Moradia', 'csv')`, [owner, account, day(back, 28)]);
    await mock.query(`insert into public.transactions (user_id, account_id, occurred_on, description, amount_cents, kind, category, source)
      values ($1, $2, $3, 'BRISANET FIBRA', -9990, 'expense', 'Moradia', 'csv')`, [owner, account, day(1, 28)]);
  }, async ({ service }) => {
    const panel = await service.dashboard(next);
    assert.ok(reads > 1);
    assert.deepEqual(values(panel), [-9990]);
  }, async (target, request, answer) => {
    if (!target.pathname.endsWith('/transactions') || request.method !== 'GET' || !target.search.includes('recurring_rule_id')) return answer();
    reads++;
    target.searchParams.set('limit', String(Math.min(cap, Number(target.searchParams.get('limit') ?? cap))));
    return answer();
  });
});

// Function level: the fake database is what would be measured through the panel.
test('ten thousand entries of one value are read in little time', () => {
  const history = Array.from({ length: 10_000 }, (_, index) => ({
    date: day(1 + (index % 12), 1 + (index % 28)), description: `LOJA ${index % 200}`, amount: index % 4 ? -5000 : 5000,
    kind: index % 4 ? 'expense' : 'income', category: 'Compras', accountId: `a${index % 2}`, source: 'pluggy',
  }));
  const start = performance.now();
  detectSeries(history, new Map(), day(0, 1));
  const took = performance.now() - start;
  assert.ok(took < 1500, `${Math.round(took)} ms`);
});
