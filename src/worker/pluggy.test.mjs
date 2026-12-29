import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { bankFeeOf, bankNameFor, invoiceMonthFor, mapTransaction, billsDueDay, officialBills, purchasesAreNegative, saoPauloDate, spreadInstallments } from './mapping.ts';

test('Meu Pluggy connections take the bank name from their accounts', () => {
  assert.equal(bankNameFor('Banco Inter', []), 'Banco Inter');
  assert.equal(bankNameFor('MeuPluggy', [{ name: 'Conta Corrente' }, { name: 'Cartão', marketingName: 'Inter Prime' }]), 'Banco Inter');
  assert.equal(bankNameFor('Meu Pluggy', [{ name: 'NU PAGAMENTOS S.A.' }]), 'Nubank');
  assert.equal(bankNameFor('MeuPluggy', [{ name: 'Conta' }]), 'Meu Pluggy');
});
import { validSignature, validToken } from './pluggy.ts';

test('the custom header token must match exactly and be long enough', () => {
  const secret = 'f'.repeat(64);
  assert.equal(validToken(secret, secret), true);
  assert.equal(validToken(` ${secret} `, secret), true);
  assert.equal(validToken('f'.repeat(63), secret), false);
  assert.equal(validToken(null, secret), false);
  assert.equal(validToken('short', 'short'), false);
  assert.equal(validToken('', ''), false);
});

const noCategory = () => '';
const card = { type: 'CREDIT' };
const bank = { type: 'BANK' };
const context = { closingDay: 3, dueDay: 10, purchasesNegative: false, categorize: noCategory };

test('dates are kept as the São Paulo calendar day', () => {
  assert.equal(saoPauloDate('2026-11-18T02:30:00.000Z'), '2026-11-17');
  assert.equal(saoPauloDate('2026-11-18T15:00:00.000Z'), '2026-11-18');
  assert.equal(saoPauloDate('2026-11-18'), '2026-11-18');
});

test('purchases go to the invoice of the right month', () => {
  // closes 3, due 10: on/before the 3rd → this month; after → next month
  assert.equal(invoiceMonthFor('2026-11-03', 3, 10), '2026-11-01');
  assert.equal(invoiceMonthFor('2026-11-04', 3, 10), '2026-12-01');
  // closes 28, due 5 (closes the month before the due month)
  assert.equal(invoiceMonthFor('2026-11-20', 28, 5), '2026-12-01');
  assert.equal(invoiceMonthFor('2026-11-29', 28, 5), '2027-01-01');
  assert.equal(invoiceMonthFor('2026-11-29', null, 5), null);
});

test('card purchases become expenses; refunds stay positive; bill payments are skipped', () => {
  const purchase = mapTransaction({ id: 'a', date: '2026-11-05T12:00:00Z', description: 'MERCADO X', amount: 75, category: 'Groceries' }, card, context);
  assert.deepEqual(
    { amount: purchase.amount_cents, kind: purchase.kind, category: purchase.category, invoice: purchase.invoice_month, source: purchase.source, id: purchase.external_id },
    { amount: -7500, kind: 'expense', category: 'Mercado', invoice: '2026-12-01', source: 'pluggy', id: 'a' },
  );
  const refund = mapTransaction({ id: 'b', date: '2026-11-06T12:00:00Z', description: 'ESTORNO LOJA', amount: -20 }, card, context);
  assert.equal(refund.kind, 'refund');
  assert.equal(refund.amount_cents, 2000);
  assert.equal(mapTransaction({ id: 'c', date: '2026-11-10T12:00:00Z', description: 'PAGAMENTO DE FATURA', amount: -500 }, card, context), null);
  // Card-side payments often lack the word "fatura"; they must not become refunds.
  for (const description of ['PAGAMENTO ON LINE', 'PAGTO DEBITO AUTOMATICO', 'Pagamento recebido']) {
    assert.equal(mapTransaction({ id: 'c2', date: '2026-12-03', description, amount: -3029.93 }, card, context), null, description);
  }
  assert.equal(mapTransaction({ id: 'c3', date: '2026-12-03', description: 'ALIEXPRESS SAO PAULO', amount: -7.53 }, card, context).kind, 'refund');
  // Open-invoice purchases arrive PENDING and are imported; future installments are not.
  const open = mapTransaction({ id: 'd', date: '2026-11-10T12:00:00Z', description: 'LOJA', amount: 10, status: 'PENDING' }, card, { ...context, today: '2026-11-20' });
  assert.deepEqual([open.kind, open.amount_cents, open.status], ['expense', -1000, 'confirmed']);
  assert.equal(mapTransaction({ id: 'e', date: '2026-12-10T12:00:00Z', description: 'LOJA 2/3', amount: 10, status: 'PENDING' }, card, { ...context, today: '2026-11-20' }), null);
  assert.equal(mapTransaction({ id: 'g', date: '2026-11-10', description: 'PIX', amount: -10, status: 'PENDING' }, bank, context), null);
});

test('a purchase in another currency is recorded with the amount of the account currency', () => {
  const abroad = mapTransaction({ id: 'f', date: '2026-11-05T12:00:00Z', description: 'STORE NEBULA', amount: 10, currencyCode: 'USD', amountInAccountCurrency: 55.4 }, card, context);
  assert.deepEqual([abroad.kind, abroad.amount_cents], ['expense', -5540]);
});

test('an amount that already is in reais stays as it is, whatever else comes with it', () => {
  const tx = { id: 'h', date: '2026-11-05T12:00:00Z', description: 'LOJA', amount: 55.4 };
  const cents = (extra) => mapTransaction({ ...tx, ...extra }, card, context).amount_cents;
  for (const extra of [{}, { currencyCode: 'BRL' }, { currencyCode: 'USD' }]) {
    for (const converted of [undefined, null, '', 0, 55.4]) {
      assert.equal(cents({ ...extra, ...(converted !== undefined && { amountInAccountCurrency: converted }) }), -5540, JSON.stringify([extra, converted]));
    }
    assert.equal(cents(extra), -5540);
  }
});

test('savings pots, own transfers and yields are not counted as spending or income', () => {
  const owned = { type: 'BANK', owner: 'CAUE TESTE SILVA' };
  const kindOf = (tx) => {
    const row = mapTransaction({ id: 'x', date: '2026-11-16', ...tx }, owned, context);
    return [row.kind, row.category];
  };
  assert.deepEqual(kindOf({ description: 'Dinheiro reservado Cofrinho da virada', amount: -5000, category: 'Transfer - Internal' }), ['transfer', 'Cofrinho']);
  assert.deepEqual(kindOf({ description: 'Dinheiro retirado Casa', amount: 5006.36, category: 'Transfer - Internal' }), ['transfer', 'Cofrinho']);
  assert.deepEqual(kindOf({ description: 'Dinheiro reservado', amount: 5000, category: 'Investments' }), ['transfer', 'Cofrinho']);
  assert.deepEqual(kindOf({ description: 'Pix recebido - 5360 Caue Teste Silva', amount: 414.46, category: 'Transfer - PIX' }), ['transfer', 'Transferências']);
  assert.deepEqual(kindOf({ description: 'Pix enviado - Fulano', amount: -10, category: 'Same person transfer - PIX' }), ['transfer', 'Transferências']);
  assert.deepEqual(kindOf({ description: 'Rendimentos', amount: 2.52, category: 'Proceeds interests and dividends' }), ['income', 'Rendimentos']);
  assert.deepEqual(kindOf({ description: 'Pix enviado - Caue Outro', amount: -26.5, category: 'Transfer - PIX' }), ['expense', 'Transferências']);
});

test('accounts that report purchases as negative are detected', () => {
  const sandbox = [
    { id: '1', date: '2026-11-01', description: 'NETFLIX.COM', amount: -55.9 },
    { id: '2', date: '2026-11-02', description: 'UBER', amount: -20 },
    { id: '3', date: '2026-11-03', description: 'PAGAMENTO DE FATURA', amount: 300 },
  ];
  assert.equal(purchasesAreNegative(sandbox), true);
  assert.equal(purchasesAreNegative(sandbox.map((tx) => ({ ...tx, amount: -tx.amount }))), false);
  const row = mapTransaction(sandbox[0], card, { ...context, purchasesNegative: true });
  assert.equal(row.kind, 'expense');
  assert.equal(row.amount_cents, -5590);
});

test('bank transactions keep their sign and recognise card bill payments', () => {
  const salary = mapTransaction({ id: 's', date: '2026-11-05', description: 'SALARIO', amount: 1500, type: 'CREDIT', category: 'Salary' }, bank, context);
  assert.deepEqual([salary.kind, salary.amount_cents, salary.category, salary.invoice_month], ['income', 150000, 'Salário', null]);
  const pix = mapTransaction({ id: 'p', date: '2026-11-05', description: 'PIX ENVIADO FULANO', amount: -30.5, category: 'Transfer - PIX' }, bank, context);
  assert.deepEqual([pix.kind, pix.amount_cents, pix.category], ['expense', -3050, 'Transferências']);
  const bill = mapTransaction({ id: 'f', date: '2026-11-10', description: 'Pagamento fatura cartão', amount: -500, category: 'Credit card payment' }, bank, context);
  assert.deepEqual([bill.kind, bill.category], ['card_payment', 'Cartão']);
  const taxi = mapTransaction({ id: 't', date: '2026-11-10', description: 'CORRIDA', amount: -18, category: 'Taxi and ride-hailing' }, bank, context);
  assert.equal(taxi.category, 'Transporte');
});

test('the app categoriser wins over the Pluggy category', () => {
  const row = mapTransaction({ id: 'n', date: '2026-11-05', description: 'NETFLIX', amount: 39.9, category: 'Video streaming' }, card, { ...context, categorize: () => 'Assinaturas' });
  assert.equal(row.category, 'Assinaturas');
});

test('webhook signatures are checked against the raw body and time window', async () => {
  const secret = 'whsec_' + 'a'.repeat(64);
  const body = JSON.stringify({ event: 'transactions/created', itemId: 'x' });
  const t = 1_800_000_000;
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  const now = t * 1000;
  assert.equal(await validSignature(`t=${t},v1=${v1}`, body, secret, now), true);
  assert.equal(await validSignature(`t=${t},v1=${v1}`, body + ' ', secret, now), false);
  assert.equal(await validSignature(`t=${t},v1=${v1}`, body, 'whsec_other', now), false);
  assert.equal(await validSignature(`t=${t},v1=${v1}`, body, secret, now + 6 * 60_000), false);
  assert.equal(await validSignature(null, body, secret, now), false);
});

test('the bank charge is marked only when the bank classifies the operation as one', () => {
  const fee = (operationType, description) => bankFeeOf({ operationType, description });
  assert.deepEqual([fee('TARIFA', 'IOF COMPRA INTERNACIONAL'), fee('TARIFA', 'MULTA POR ATRASO'), fee('TARIFA', 'JUROS DE MORA'),
    fee('TARIFA', 'ANUIDADE'), fee('PACOTE_TARIFA_SERVICOS', 'CESTA'), fee('ENCARGOS_JUROS_CHEQUE_ESPECIAL', 'LIMITE')],
  ['iof', 'late_fee', 'interest', 'fee', 'fee', 'interest']);
  // The same words without the bank saying it is a charge: not marked.
  assert.deepEqual([fee('PAGAMENTO', 'IOF'), fee(null, 'TARIFA'), fee('PIX', 'JUROS')], [null, null, null]);
});

test('official bills: cents, charges that are charges, and what was paid towards each one', () => {
  const bill = (id, due, closing, extra) => ({ id, dueDate: `${due}T00:00:00.000Z`, billClosingDate: closing && `${closing}T00:00:00.000Z`, totalAmount: 100.5, ...extra });
  const paid = (id, date, amount) => ({ id, paymentDate: `${date}T00:00:00.000Z`, amount, valueType: 'FULL_PAYMENT' });
  const [september, october, november] = officialBills([
    bill('nov', '2026-11-10', '2026-11-03', { payments: [paid('p2', '2026-10-10', 80)], financeCharges: [] }),
    bill('sep', '2026-09-10', '2026-09-03', { minimumPaymentAmount: 15, financeCharges: [
      { type: 'IOF', amount: 1.23 }, { type: 'LATE_PAYMENT_FEE', amount: 2 }, { type: 'LATE_PAYMENT_INTEREST', amount: 3 },
      { type: 'OTHER', amount: 5, additionalInfo: 'Anuidade' }, { type: 'OTHER', amount: 900, additionalInfo: 'Saldo em atraso' },
      { type: 'OTHER', amount: 7, additionalInfo: 'Juros de dívida encerrada' }] }),
    // The payment of September's bill listed on October's.
    bill('oct', '2026-10-10', '2026-10-03', { payments: [paid('p1', '2026-09-10', 100.5)] }),
  ]);
  assert.deepEqual(september, { id: 'sep', due: '2026-09-10', closing: '2026-09-03', total: 10050, minimum: 1500,
    charges: [{ kind: 'iof', amount: 123 }, { kind: 'late_fee', amount: 200 }, { kind: 'interest', amount: 300 }, { kind: 'fee', amount: 500 }], paid: 10050 });
  assert.deepEqual([october.paid, october.charges], [8000, null]);
  // The newest bill: nobody said yet. [] means the bank says there are no charges.
  assert.deepEqual([november.paid, november.charges], [null, []]);
  // A bank that never lists payments didn't say.
  assert.deepEqual(officialBills([bill('a', '2026-09-10', null), bill('b', '2026-10-10', null)]).map((row) => row.paid), [null, null]);
});

test('official bills: what was paid is only said when the payments leave no doubt', () => {
  // Closes on the 28th, due on the 5th; payments are listed on the bill of the cycle they were made in.
  const bills = (totals, payments) => ['10', '11', '12'].map((month, index) => ({
    id: month, totalAmount: totals[index],
    dueDate: `${month === '12' ? '2027-01' : month === '11' ? '2026-12' : '2026-11'}-05T00:00:00.000Z`,
    billClosingDate: `2026-${month}-28T00:00:00.000Z`,
    payments: payments.filter(([date]) => date > `2026-${String(month - 1).padStart(2, '0')}-28` && (month === '12' || date <= `2026-${month}-28`))
      .map(([date, amount]) => ({ id: date, paymentDate: `${date}T00:00:00.000Z`, amount })),
  }));
  const paid = (totals, payments) => officialBills(bills(totals, payments)).map((row) => row.paid);
  const october = ['2026-11-05', 100];
  // November paid before it closed: October keeps only its own total, November is not called unpaid.
  assert.deepEqual(paid([100, 200, 50], [october, ['2026-11-20', 200]]), [10000, null, null]);
  // Partly paid.
  assert.deepEqual(paid([100, 200, 50], [october, ['2026-12-05', 80]]), [10000, 8000, null]);
  // In two parts.
  assert.deepEqual(paid([100, 200, 50], [october, ['2026-12-05', 100], ['2026-12-15', 100]]), [10000, 20000, null]);
  // One part before it closed and one after: the total may already be net of the first.
  assert.deepEqual(paid([100, 200, 50], [october, ['2026-11-20', 100], ['2026-12-05', 100]]), [10000, null, null]);
  // What was paid ahead of one bill and not used carries to the ones after it.
  assert.deepEqual(paid([100, 100, 200], [october, ['2026-11-20', 300], ['2027-01-05', 80]]), [10000, null, null]);
  // More than the total: the total.
  assert.deepEqual(paid([100, 200, 50], [october, ['2026-12-05', 260]]), [10000, 20000, null]);
  // Nothing to pay (zero or credit).
  assert.deepEqual(paid([0, -30, 50], [october, ['2026-12-05', 10]]), [null, null, null]);
  // The oldest one received something before it closed, maybe already counted in its total.
  assert.equal(paid([100, 200, 50], [['2026-10-10', 40], ['2026-11-05', 60]])[0], null);
  // A bill missing from the list: its payments are not given to the one before, and after it only a full payment counts.
  const [before, , after] = bills([100, 200, 300], [['2026-12-05', 200], ['2027-01-05', 120]]);
  assert.deepEqual(officialBills([before, after]).map((row) => row.paid), [null, null]);
});

test('installments sent all at once on the purchase date go one per month; monthly ones stay', () => {
  const row = (description, n, count, date, invoice = null) =>
    ({ description, installment_number: n, installment_count: count, occurred_on: date, invoice_month: invoice });
  const duo = [1, 2, 3, 12].map((n) => row('CP PARC DUO GOURMET', n, 12, '2026-11-05'));
  const shop = [row('LOJAS RENNER', 1, 2, '2026-06-09', '2026-07-01'), row('LOJAS RENNER', 2, 2, '2026-07-10', '2026-08-01')];
  const result = spreadInstallments([...duo, ...shop, row('Mercado', null, null, '2026-11-05')]);
  assert.deepEqual(result.slice(0, 4).map((r) => r.occurred_on), ['2026-11-05', '2026-12-05', '2027-01-05', '2027-10-05']);
  assert.deepEqual(result.slice(4, 6), shop);
  assert.deepEqual(spreadInstallments([row('X', 1, 3, '2026-01-31', '2026-02-01'), row('X', 2, 3, '2026-01-31', '2026-02-01')])[1],
    row('X', 2, 3, '2026-02-28', '2026-03-01'));
  // Only installments 3 and 4 arrived: the date is still the purchase date.
  assert.deepEqual(spreadInstallments([row('Y', 3, 4, '2026-12-30', '2027-02-01'), row('Y', 4, 4, '2026-12-30', '2027-02-01')])
    .map((r) => [r.occurred_on, r.invoice_month]), [['2027-02-28', '2027-04-01'], ['2027-03-30', '2027-05-01']]);
});

test('installments paid ahead, charged together later, stay in the current invoice', () => {
  const row = (n, date, description = 'LOJA PARCELADA') => ({ description, installment_number: n, installment_count: 4, occurred_on: date, invoice_month: null });
  const ahead = [row(2, '2026-12-29'), row(3, '2026-12-29'), row(4, '2026-12-29')];
  // The first one came in the same read, or was stored by an earlier one.
  assert.deepEqual(spreadInstallments([row(1, '2026-12-24'), ...ahead]).slice(1), ahead);
  assert.deepEqual(spreadInstallments(ahead, [row(1, '2026-10-24'), row(2, '2027-01-24')]), ahead);
  // The same day as the first one is how the bank sends the whole purchase at once: one per month, as before.
  const moved = ['2027-01-29', '2027-02-28', '2027-03-29'];
  assert.deepEqual(spreadInstallments([row(1, '2026-12-29'), ...ahead]).slice(1).map((r) => r.occurred_on), moved);
  assert.deepEqual(spreadInstallments(ahead, [row(1, '2026-12-29')]).map((r) => r.occurred_on), moved);
  assert.deepEqual(spreadInstallments(ahead, [row(1, '2026-10-24', 'OUTRA LOJA')]).map((r) => r.occurred_on), moved);
});

test('the due day follows the last three official bills only when weekends and the turn of the month cannot explain it', () => {
  const bills = (...dates) => dates.map((date) => ({ id: date, dueDate: `${date}T00:00:00.000Z`, totalAmount: 1 }));
  const eighth = bills('2026-10-08', '2026-11-08', '2026-12-08');
  assert.equal(billsDueDay(eighth, 7), 8);
  assert.equal(billsDueDay(eighth, 9), 8);
  assert.equal(billsDueDay(bills('2026-09-20', ...['2026-10-08', '2026-11-08', '2026-12-08']), 7), 8, 'only the last three count');
  assert.equal(billsDueDay(eighth, 8), null);
  assert.equal(billsDueDay(eighth, 6), null, 'two days apart is another thing');
  assert.equal(billsDueDay(eighth, null), null);
  assert.equal(billsDueDay(eighth.slice(1), 7), null, 'two bills are not enough');
  assert.equal(billsDueDay(bills('2026-10-08', '2026-11-09', '2026-12-08'), 7), null);
  // O dia 8 caiu no domingo em fevereiro e março: as datas no dia 9 são o vencimento adiado.
  assert.equal(billsDueDay(bills('2026-02-09', '2026-03-09', '2026-04-09'), 8), null);
  // Vencimento no dia 31 que o banco joga para o dia 1º não vira dia 1.
  assert.equal(billsDueDay(bills('2026-10-01', '2026-11-01', '2026-12-01'), 31), null);
  assert.equal(billsDueDay(bills('2026-12-28', '2027-01-28', '2027-02-28'), 29), 28);
});
