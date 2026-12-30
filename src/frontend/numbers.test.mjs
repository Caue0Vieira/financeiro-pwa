import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bankMoment, missingText, quietSince, oldBank, oldBankText, paidBills, paidByItself, questions, questionTitle, toPayNow, whyText } from './numbers.ts';

const now = new Date('2026-12-29T15:00:00Z');
const bank = (name, bankUpdatedAt, stale = []) => ({ itemId: name, name, accountIds: [], bankUpdatedAt, stale });
const rule = (id, extra) => ({ id, description: id, amount: -1000, kind: 'expense', category: 'Moradia', startMonth: '2026-12', day: 5, ...extra });
const match = (id, extra) => ({
  id, kind: 'recurrence', status: 'suggested', transactionId: `t${id}`, month: '2026-12', reason: 'amount', createdAt: '2026-12-10T00:00:00Z',
  recurrenceId: 'luz', entry: { date: '2026-12-06', description: 'Pix para Alguém', amount: -1100 }, ...extra,
});
const panel = (extra) => ({ month: '2026-12', toPay: 5000, recurrences: [rule('luz')], upcoming: [], cards: [], accounts: [], invoices: [], matches: [], ...extra });

test('hora do banco: hoje, ontem e dia, no fuso de São Paulo', () => {
  assert.equal(bankMoment('2026-12-29T13:05:00Z', now), 'hoje às 10h05');
  assert.equal(bankMoment('2026-12-28T17:00:00Z', now), 'ontem às 14h');
  // 01:00 em Londres ainda é a noite anterior no Brasil.
  assert.equal(bankMoment('2026-12-27T01:00:00Z', now), 'em 26 de dez às 22h');
});

test('dado antigo só a partir de 48 h sem o banco atualizar', () => {
  assert.equal(oldBank([bank('Inter', '2026-12-27T15:00:01Z')], now), null);
  assert.equal(oldBank([bank('Inter', null)], now), null);
  assert.equal(oldBank(undefined, now), null);
  const old = oldBank([bank('Inter', '2026-12-28T17:00:00Z'), bank('Nubank', '2026-12-26T12:00:00Z')], now);
  assert.equal(oldBankText(old), 'Nubank atualizou em 26 de dez, há 3 dias. Os números podem estar atrasados.');
});

test('o que faltou na atualização, no singular e no plural', () => {
  assert.equal(missingText(['creditCards']), 'Faltou o cartão');
  assert.equal(missingText(['transactions']), 'Faltaram os lançamentos');
  assert.equal(missingText(['accounts', 'creditCards']), 'Faltaram a conta e o cartão');
  assert.equal(missingText([]), '');
});

test('uma pergunta por vez: o mês da tela primeiro, sem a já respondida nem a de regra apagada', () => {
  const data = panel({ matches: [
    match('antiga', { month: '2026-11', createdAt: '2026-12-20T00:00:00Z' }),
    match('nova', {}),
    match('orfa', { recurrenceId: 'apagada' }),
    match('paga', { status: 'applied' }),
  ] });
  assert.deepEqual(questions(data).map((item) => item.id), ['nova', 'antiga']);
  assert.deepEqual(questions(data, new Set(['nova'])).map((item) => item.id), ['antiga']);
  assert.deepEqual(questions({ ...data, failedParts: ['matches'] }), []);
  assert.equal(questionTitle(data, data.matches[1]), 'Este Pix é de luz?');
  assert.equal(questionTitle(data, data.matches[0]), 'Este Pix é de luz de novembro?');
});

test('o motivo em uma linha diz se foi a regra ou o usuário', () => {
  assert.equal(whyText(match('a', { reason: 'total', kind: 'invoice_payment' })), 'Mesmo valor da fatura.');
  assert.match(whyText(match('a', { confirmedAt: '2026-12-29T00:00:00Z' })), /^Você confirmou\./);
});

test('já pago soma contas fixas sem pendência e faturas com pagamento, com o valor do banco', () => {
  const data = panel({
    recurrences: [rule('luz'), rule('agua'), rule('tv', { cardId: 'c1' }), rule('depois', { startMonth: '2027-01' })],
    upcoming: [{ recurrenceId: 'agua' }],
    cards: [{ id: 'c1', name: 'Principal' }],
    invoices: [{ cardId: 'c1', month: '2026-12', total: 500, paid: 500 }],
    matches: [match('m1', { status: 'applied' }), match('m2', { status: 'applied', kind: 'invoice_payment', recurrenceId: undefined, cardId: 'c1' })],
  });
  assert.deepEqual(paidBills(data).map(({ name, amount, date }) => [name, amount, date]), [['luz', 1100, '2026-12-06'], ['Fatura Principal', 500, '2026-12-06']]);
  assert.equal(paidByItself(data), 2);
});

test('a pagar muda de nome quando uma parte falhou e deixa as faturas de fora', () => {
  const data = panel({ invoices: [{ total: 3000, paid: 1000 }] });
  assert.deepEqual(toPayNow(data), { title: 'A pagar no mês', value: 5000, incomplete: false });
  assert.deepEqual(toPayNow({ ...data, failedParts: ['invoices'] }), { title: 'A pagar, sem as faturas', value: 3000, incomplete: true });
  assert.equal(toPayNow({ ...data, failedParts: ['invoices', 'recurrences'] }).title, 'A pagar, sem as faturas e as contas fixas');
  // Paid according to the bank: the server already left it out.
  const paidByBank = panel({ toPay: 2000, invoices: [{ total: 3000, paid: 0, bill: { total: 3000, paid: 3000 } }] });
  assert.equal(toPayNow(paidByBank).value, 2000);
});

test('a connection dated today with no entry for days says the day of the last one instead', () => {
  const since = (bankUpdatedAt, lastEntryOn) => quietSince({ bankUpdatedAt, lastEntryOn }, now);
  assert.equal(since('2026-12-29T13:00:00Z', '2026-12-24'), '2026-12-24');
  // A weekend without buying anything keeps the date of the update.
  assert.equal(since('2026-12-29T13:00:00Z', '2026-12-27'), null);
  assert.equal(since('2026-12-25T03:21:00Z', '2026-12-24'), null);
  assert.equal(since(null, '2026-12-24'), '2026-12-24');
  assert.equal(since('2026-12-29T13:00:00Z', null), null);
  assert.equal(quietSince(undefined, now), null);
});
