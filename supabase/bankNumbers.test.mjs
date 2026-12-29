// Números certos a partir do banco: mês da fatura, fatura paga, conta fixa reconhecida, desfazer. Dados fictícios.
import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoiceDates, invoiceMonthOf } from '../src/date.ts';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

async function schema() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;
    grant usage on schema public to authenticated,anon,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
    grant usage on schema storage to authenticated,anon; grant all on storage.objects to authenticated,anon;
  `);
  const dir = new URL('./migrations/', import.meta.url);
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec((await readFile(new URL(name, dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
  await db.query('insert into auth.users(id) values ($1),($2)', [A, B]);
  return db;
}

const q = async (db, sql, params = []) => (await db.query(sql, params)).rows;
const one = async (db, sql, params = []) => (await q(db, sql, params))[0];
const asServer = (db) => db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
const asUser = (db, user) => db.exec(`reset role; select set_config('request.jwt.claim.sub','${user}',false); set role authenticated;`);

/** Dia `day` do mês que fica `back` meses antes do atual (os casamentos olham só os últimos 12 meses). */
const now = new Date();
const monthBack = (back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
const on = (back, day) => `${monthBack(back)}-${String(day).padStart(2, '0')}`;

let entry = 0;
async function add(db, { user = A, account = null, card = null, date, description = 'Compra', amount, kind = 'expense', source = 'pluggy', status = 'confirmed', category = 'Casa', invoiceMonth = null, rule = null }) {
  const id = `ext-${++entry}`;
  const row = await one(db, `insert into public.transactions
    (user_id,account_id,card_id,occurred_on,description,amount_cents,kind,category,status,source,external_id,invoice_month,recurring_rule_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
  [user, account, card, date, description, amount, kind, category, status, source, id, invoiceMonth, rule]);
  return { id: row.id, external: id };
}
const account = async (db, user = A) => (await one(db, "insert into public.accounts(user_id,name) values ($1,'Banco') returning id", [user])).id;
const card = async (db, { user = A, closing = null, due = 5 } = {}) =>
  (await one(db, "insert into public.cards(user_id,name,closing_day,due_day) values ($1,'Cartão',$2,$3) returning id", [user, closing, due])).id;
const rule = async (db, { user = A, description = 'Aluguel', amount = -180000, day = 5, kind = 'expense', back = 2, cardId = null, category = 'Moradia' } = {}) =>
  (await one(db, `insert into public.recurring_rules(user_id,description,amount_cents,kind,category,day_of_month,starts_on,card_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [user, description, amount, kind, category, day, `${monthBack(back)}-01`, cardId])).id;
const cycle = async (db, cardId, { bankClosing = null, bankDue = null, bills = [], user = A } = {}) =>
  (await one(db, 'select public.set_card_cycle($1,$2,$3,$4,$5::jsonb) as r', [user, cardId, bankClosing, bankDue, JSON.stringify(bills)])).r;
const match = async (db, apply = true, user = A) => (await one(db, 'select public.match_bank_data($1,$2) as r', [user, apply])).r;
const months = async (db, cardId) => (await q(db, 'select occurred_on::text as date, invoice_month::text as month from public.transactions where card_id=$1 order by occurred_on', [cardId]))
  .map((row) => [row.date, row.month?.slice(0, 7) ?? null]);
const paidFor = async (db, cardId, month) => Number((await one(db, `select coalesce(sum(p.amount_cents),0) as paid from public.invoice_payments p
  join public.invoices i on i.id=p.invoice_id where i.card_id=$1 and i.month=$2`, [cardId, `${month}-01`])).paid);

test('o dia da fatura no banco é o mesmo de src/date.ts', async () => {
  const db = await schema();
  for (const [closing, due] of [[28, 5], [3, 10], [31, 7], [1, 8]]) {
    for (const date of ['2026-01-31', '2026-02-28', '2026-03-01', '2026-12-29', '2027-01-03']) {
      const row = await one(db, 'select public.invoice_month_of($1,$2,$3)::text as m, public.invoice_closing_date($1::date - (extract(day from $1::date)::int - 1), $2, $3)::text as c', [date, closing, due]);
      assert.equal(row.m.slice(0, 7), invoiceMonthOf(date, closing, due), `${date} ${closing}/${due}`);
      assert.equal(row.c, invoiceDates(date.slice(0, 7), closing, due).closingDate);
    }
  }
});

test('sem o dia de fechamento, a compra do dia 27 não cai na fatura que venceu antes dela', async () => {
  const db = await schema();
  const id = await card(db);
  await add(db, { card: id, date: '2026-12-10', amount: -10000 });
  await add(db, { card: id, date: '2026-12-27', amount: -20000 });
  assert.deepEqual(await months(db, id), [['2026-12-10', null], ['2026-12-27', null]]);
  assert.deepEqual(await cycle(db, id), { closing_day: 28, source: 'estimate' });
  assert.deepEqual(await months(db, id), [['2026-12-10', '2027-01'], ['2026-12-27', '2027-01']]);
  const fixes = await q(db, "select old, new from public.data_fixes where fix='invoice_month'");
  assert.equal(fixes.length, 2);
  assert.equal(fixes[0].old.invoice_month, null);
});

test('o usuário corrige o dia: as compras antigas acompanham e o dia dele não é sobrescrito', async () => {
  const db = await schema();
  const id = await card(db);
  await add(db, { card: id, date: '2026-12-10', amount: -10000 });
  await add(db, { card: id, date: '2026-12-27', amount: -20000 });
  await cycle(db, id);
  await asUser(db, A);
  await db.query('select public.confirm_card_closing_day($1,$2)', [id, 20]);
  await asServer(db);
  assert.deepEqual(await months(db, id), [['2026-12-10', '2027-01'], ['2026-12-27', '2027-02']]);
  assert.deepEqual(await cycle(db, id, { bankClosing: 25 }), { closing_day: 20, source: 'user' });
  // Um lançamento cujo mês o usuário escolheu fica onde ele pôs.
  await asUser(db, A);
  await db.query("update public.transactions set invoice_month='2027-03-01' where card_id=$1 and occurred_on='2026-12-10'", [id]);
  await db.query('select public.confirm_card_closing_day($1,$2)', [id, 28]);
  await asServer(db);
  assert.deepEqual(await months(db, id), [['2026-12-10', '2027-03'], ['2026-12-27', '2027-01']]);
});

test('a fatura oficial manda: cada compra no mês dela e o fechamento vem dela', async () => {
  const db = await schema();
  const id = await card(db);
  const early = await add(db, { card: id, date: '2026-11-25', amount: -10000 });
  const late = await add(db, { card: id, date: '2026-12-27', amount: -20000 });
  const open = await add(db, { card: id, date: '2026-12-29', amount: -30000 });
  const bills = [
    { id: 'nov', due: '2026-12-05', closing: '2026-11-26', purchases: [early.external] },
    { id: 'dez', due: '2027-01-05', closing: '2026-12-28', purchases: [late.external] },
  ];
  assert.deepEqual(await cycle(db, id, { bills }), { closing_day: 28, source: 'bills' });
  assert.deepEqual(await months(db, id), [['2026-11-25', '2026-12'], ['2026-12-27', '2027-01'], ['2026-12-29', '2027-02']]);
  assert.equal((await one(db, 'select bill_id from public.transactions where external_id=$1', [late.external])).bill_id, 'dez');
  assert.equal((await one(db, 'select bill_id from public.transactions where external_id=$1', [open.external])).bill_id, null);
});

test('faturas sem data de fechamento: o dia sai das compras de cada uma', async () => {
  const db = await schema();
  const id = await card(db, { due: 10 });
  const bills = [];
  for (let back = 4; back >= 1; back--) {
    // Fecha dia 3: compras de 4 do mês anterior a 3 entram na fatura que vence dia 10.
    const a = await add(db, { card: id, date: on(back + 1, 4), amount: -1000 });
    const b = await add(db, { card: id, date: on(back, 3), amount: -2000 });
    bills.push({ id: `b${back}`, due: on(back, 10), closing: null, purchases: [a.external, b.external] });
  }
  assert.deepEqual(await cycle(db, id, { bills }), { closing_day: 3, source: 'bills' });
});

test('sem fatura oficial, os pagamentos que batem com o total revelam o fechamento', async () => {
  const db = await schema();
  const bank = await account(db);
  const id = await card(db, { due: 10 });
  for (let back = 4; back >= 2; back--) {
    await add(db, { card: id, date: on(back, 1), amount: -10000 * back });
    await add(db, { card: id, date: on(back, 2), amount: -700 * back });
    await add(db, { card: id, date: on(back, 20), amount: -333 * back });
  }
  for (let back = 3; back >= 2; back--) {
    // Fecha dia 1: a fatura que vence no mês tem as compras de 2 do mês anterior a 1 deste.
    const total = 10000 * back + 700 * (back + 1) + 333 * (back + 1);
    await add(db, { account: bank, date: on(back, 9), amount: -total, kind: 'card_payment', description: 'PAGAMENTO DE FATURA' });
  }
  const result = await cycle(db, id);
  assert.equal(result.source, 'payments');
  assert.equal(result.closing_day, 1);
});

test('aluguel e fatura pagos pelo banco deixam de aparecer "a pagar" e dá para desfazer', async () => {
  const db = await schema();
  const bank = await account(db);
  const id = await card(db, { closing: 28, due: 5 });
  const rent = await rule(db, { day: 5, back: 0 });
  const month = monthBack(0);
  await add(db, { card: id, date: on(1, 15), amount: -100000, invoiceMonth: `${month}-01` });
  const pix = await add(db, { account: bank, date: on(0, 5), amount: -180000, description: 'PIX ENVIADO ALUGUEL IMOBILIARIA', category: 'Sem categoria' });
  const bill = await add(db, { account: bank, date: on(0, 4), amount: -100000, kind: 'card_payment', description: 'PAGAMENTO DE FATURA' });

  assert.deepEqual(await match(db, false), { recurrence_applied: 1, recurrence_suggested: 0, invoice_applied: 1, invoice_suggested: 0 });
  assert.equal((await q(db, 'select 1 from public.bank_matches')).length, 0, 'a contagem não grava');
  assert.equal(await paidFor(db, id, month), 0);

  assert.deepEqual(await match(db), { recurrence_applied: 1, recurrence_suggested: 0, invoice_applied: 1, invoice_suggested: 0 });
  const tx = await one(db, 'select recurring_rule_id, category from public.transactions where id=$1', [pix.id]);
  assert.equal(tx.recurring_rule_id, rent);
  assert.equal(tx.category, 'Moradia');
  assert.equal(await paidFor(db, id, month), 100000);
  assert.deepEqual(await match(db), { recurrence_applied: 0, recurrence_suggested: 0, invoice_applied: 0, invoice_suggested: 0 }, 'rodar de novo não muda nada');

  const applied = await q(db, 'select id, kind, reason from public.bank_matches order by kind');
  assert.deepEqual(applied.map((row) => [row.kind, row.reason]), [['invoice_payment', 'total'], ['recurrence', 'name']]);
  const ids = applied.map((row) => row.id);
  await asUser(db, A);
  for (const matchId of ids) await db.query('select public.accept_bank_match($1)', [matchId]); // "Está certo"
  for (const matchId of ids) await db.query('select public.reject_bank_match($1)', [matchId]);
  // "Era esse mesmo" e desfazer de novo.
  for (const matchId of ids) await db.query('select public.accept_bank_match($1)', [matchId]);
  await asServer(db);
  assert.equal(await paidFor(db, id, month), 100000);
  await asUser(db, A);
  for (const matchId of ids) await db.query('select public.reject_bank_match($1)', [matchId]);
  await asServer(db);
  assert.equal(await paidFor(db, id, month), 0);
  assert.equal((await one(db, 'select recurring_rule_id from public.transactions where id=$1', [pix.id])).recurring_rule_id, null);
  assert.equal((await one(db, 'select category from public.transactions where id=$1', [pix.id])).category, 'Sem categoria');
  const payment = await one(db, 'select kind, allocated_amount_cents from public.transactions where id=$1', [bill.id]);
  assert.deepEqual(payment, { kind: 'card_payment', allocated_amount_cents: null });
  assert.deepEqual(await match(db), { recurrence_applied: 0, recurrence_suggested: 0, invoice_applied: 0, invoice_suggested: 0 }, 'o desfeito não volta');
});

test('"lançar sozinho" não soma a despesa em dobro quando o banco traz a mesma', async () => {
  const db = await schema();
  const bank = await account(db);
  const rent = await rule(db, { day: 5, back: 0 });
  const auto = await add(db, { date: on(0, 5), amount: -180000, source: 'recurring', rule: rent, description: 'Aluguel', category: 'Moradia' });
  await db.query("insert into public.receipts(user_id,transaction_id,name,content_type,size_bytes,path) values ($1,$2,'r.pdf','application/pdf',10,$3)", [A, auto.id, `${A}/r.pdf`]);
  await add(db, { account: bank, date: on(0, 6), amount: -180000, description: 'PIX ENVIADO ALUGUEL IMOBILIARIA' });
  const total = async () => Number((await one(db, "select -sum(amount_cents) as t from public.transactions where status='confirmed' and user_id=$1", [A])).t);
  assert.equal(await total(), 360000);
  assert.equal((await match(db)).recurrence_applied, 1);
  assert.equal(await total(), 180000);
  const { id } = await one(db, 'select id from public.bank_matches');
  await asUser(db, A);
  await db.query('select public.reject_bank_match($1)', [id]);
  await asServer(db);
  assert.equal(await total(), 360000);
  assert.equal((await one(db, 'select transaction_id from public.receipts')).transaction_id, auto.id, 'o comprovante volta');
});

test('casamento duvidoso vira sugestão; aceito uma vez, o mês seguinte é automático', async () => {
  const db = await schema();
  const bank = await account(db);
  const gym = await rule(db, { description: 'Academia', amount: -9900, day: 10, back: 1, category: 'Saúde' });
  const first = await add(db, { account: bank, date: on(1, 10), amount: -9900, description: 'PAG SMARTFIT UNIDADE' });
  assert.deepEqual(await match(db), { recurrence_applied: 0, recurrence_suggested: 1, invoice_applied: 0, invoice_suggested: 0 });
  assert.equal((await one(db, 'select recurring_rule_id from public.transactions where id=$1', [first.id])).recurring_rule_id, null);
  const { id } = await one(db, "select id from public.bank_matches where status='suggested'");

  await asUser(db, B);
  await assert.rejects(() => db.query('select public.accept_bank_match($1)', [id]));
  await assert.rejects(() => db.query('select public.reject_bank_match($1)', [id]));
  assert.equal((await q(db, 'select 1 from public.bank_matches')).length, 0, 'B não vê as de A');
  await assert.rejects(() => db.query('select public.match_bank_data($1,true)', [A]), /permission denied/);
  await assert.rejects(() => db.query('select public.apply_bank_match($1)', [id]), /permission denied/);
  await assert.rejects(() => db.query('select public.set_card_cycle($1,$1)', [A]), /permission denied/);
  await assert.rejects(() => db.query('select * from public.data_fixes'), /permission denied/);

  await asUser(db, A);
  await db.query('select public.accept_bank_match($1)', [id]);
  await asServer(db);
  assert.equal((await one(db, 'select recurring_rule_id from public.transactions where id=$1', [first.id])).recurring_rule_id, gym);
  await add(db, { account: bank, date: on(0, 1), amount: -10800, description: 'PAG SMARTFIT UNIDADE' });
  assert.equal((await match(db)).recurrence_applied, 1);
});

test('dois lançamentos iguais ou duas contas do mesmo valor não são decididos sozinhos', async () => {
  const db = await schema();
  const bank = await account(db);
  await rule(db, { description: 'Condominio', amount: -50000, day: 10, back: 0 });
  await add(db, { account: bank, date: on(0, 9), amount: -50000, description: 'PIX ENVIADO UM' });
  await add(db, { account: bank, date: on(0, 11), amount: -50000, description: 'PIX ENVIADO DOIS' });
  assert.deepEqual(await match(db), { recurrence_applied: 0, recurrence_suggested: 1, invoice_applied: 0, invoice_suggested: 0 });
});

test('pagamento parcial de fatura é só sugestão', async () => {
  const db = await schema();
  const bank = await account(db);
  const id = await card(db, { closing: 28, due: 5 });
  await add(db, { card: id, date: on(1, 15), amount: -100000, invoiceMonth: `${monthBack(0)}-01` });
  await add(db, { account: bank, date: on(0, 4), amount: -98000, kind: 'card_payment', description: 'PAGAMENTO DE FATURA' });
  assert.deepEqual(await match(db), { recurrence_applied: 0, recurrence_suggested: 0, invoice_applied: 0, invoice_suggested: 1 });
  const { id: matchId } = await one(db, 'select id from public.bank_matches');
  await asUser(db, A);
  await db.query('select public.accept_bank_match($1)', [matchId]);
  await asServer(db);
  assert.equal(await paidFor(db, id, monthBack(0)), 98000);
});

test('valor igual sem nome que confirme vira pergunta, nunca pagamento sozinho', async () => {
  const db = await schema();
  const bank = await account(db);
  await rule(db, { description: 'Academia', amount: -10000, day: 5, back: 0 });
  await add(db, { account: bank, date: on(0, 5), amount: -10000, description: 'PIX ENVIADO JOAO DA SILVA' });
  assert.deepEqual(await match(db), { recurrence_applied: 0, recurrence_suggested: 1, invoice_applied: 0, invoice_suggested: 0 });
});

test('descrição genérica confirmada uma vez não é aprendida', async () => {
  const db = await schema();
  const bank = await account(db);
  const rent = await rule(db, { day: 10, back: 1 });
  await add(db, { account: bank, date: on(1, 10), amount: -180000, description: 'PIX ENVIADO' });
  await match(db);
  const { id } = await one(db, "select id from public.bank_matches where status='suggested'");
  await asUser(db, A);
  await db.query('select public.accept_bank_match($1)', [id]);
  await asServer(db);
  assert.equal((await one(db, 'select match_key from public.recurring_rules where id=$1', [rent])).match_key, null);
  await add(db, { account: bank, date: on(0, 3), amount: -145000, description: 'PIX ENVIADO' });
  assert.equal((await match(db)).recurrence_applied, 0);
});

test('apagar o lançamento do banco devolve o "lançar sozinho" com o comprovante; excluir a conta continua funcionando', async () => {
  const db = await schema();
  const bank = await account(db);
  const rent = await rule(db, { day: 5, back: 0 });
  const auto = await add(db, { date: on(0, 5), amount: -180000, source: 'recurring', rule: rent, description: 'Aluguel', category: 'Moradia' });
  await db.query("insert into public.receipts(user_id,transaction_id,name,content_type,size_bytes,path) values ($1,$2,'r.pdf','application/pdf',10,$3)", [A, auto.id, `${A}/r.pdf`]);
  const pix = async () => add(db, { account: bank, date: on(0, 6), amount: -180000, description: 'PIX ALUGUEL' });
  const state = async () => [(await q(db, 'select id from public.transactions where user_id=$1', [A])).map((row) => row.id),
    (await q(db, 'select transaction_id from public.receipts')).map((row) => row.transaction_id), (await q(db, 'select 1 from public.bank_matches')).length];
  const first = await pix();
  assert.equal((await match(db)).recurrence_applied, 1);
  await db.query('delete from public.transactions where id=$1', [first.id]); // webhook transactions/deleted
  assert.deepEqual(await state(), [[auto.id], [auto.id], 0]);
  const again = await pix();
  assert.equal((await match(db)).recurrence_applied, 1);
  await asUser(db, A);
  await db.query('delete from public.transactions where id=$1', [again.id]); // excluído no app
  await asServer(db);
  assert.deepEqual(await state(), [[auto.id], [auto.id], 0]);
  await pix();
  await match(db);
  await db.query('delete from auth.users where id=$1', [A]);
  assert.equal((await q(db, 'select 1 from public.transactions where user_id=$1', [A])).length, 0);
});

test('parcelas compradas nos dias 29 a 31 ficam uma em cada fatura', async () => {
  const db = await schema();
  const id = await card(db, { closing: null, due: 5 });
  const dates = ['2026-12-30', '2027-01-30', '2027-02-28', '2027-03-30'];
  for (const [index, date] of dates.entries()) {
    const row = await add(db, { card: id, date, amount: -10000, description: 'LOJA PARCELADA' });
    await db.query('update public.transactions set installment_number=$2, installment_count=4 where id=$1', [row.id, index + 1]);
  }
  await cycle(db, id, { bankClosing: 28 });
  assert.deepEqual((await months(db, id)).map(([, month]) => month), ['2027-02', '2027-03', '2027-04', '2027-05']);
});

test('mudar o dia de fechamento não reescreve fatura paga; fatura fechada só muda quando o usuário informa o dia', async () => {
  const db = await schema();
  const bank = await account(db);
  const id = await card(db, { closing: null, due: 10 });
  for (let back = 5; back >= 2; back--) await add(db, { card: id, date: on(back, 4), amount: -5000 });
  await cycle(db, id, { bankClosing: 3 });
  const before = await months(db, id);
  const paidMonth = before[0][1];
  const bill = await add(db, { account: bank, date: `${paidMonth}-10`, amount: -5000, kind: 'card_payment', description: 'PAGAMENTO DE FATURA' });
  const invoice = (await one(db, 'insert into public.invoices(user_id,card_id,month,amount_cents) values ($1,$2,$3,5000) returning id', [A, id, `${paidMonth}-01`])).id;
  await db.query('insert into public.invoice_payments(user_id,invoice_id,transaction_id,amount_cents,paid_on) values ($1,$2,$3,5000,$4)', [A, invoice, bill.id, `${paidMonth}-10`]);
  await cycle(db, id, { bankClosing: 4 });
  assert.deepEqual(await months(db, id), before, 'o banco mudando o dia não mexe no que já fechou');
  await asUser(db, A);
  await db.query('select public.confirm_card_closing_day($1,5)', [id]);
  await asServer(db);
  const after = await months(db, id);
  assert.equal(after[0][1], paidMonth, 'fatura paga continua');
  assert.ok(after.slice(2).every(([, month], index) => month !== before[index + 2][1]), 'as fechadas sem pagamento acompanham o usuário');
});

test('nota, etiqueta e comprovante postos no lançamento do banco depois do casamento voltam com a linha', async () => {
  const db = await schema();
  const bank = await account(db);
  const rent = await rule(db, { day: 5, back: 0 });
  const auto = await add(db, { date: on(0, 5), amount: -180000, source: 'recurring', rule: rent, description: 'Aluguel' });
  await db.query("update public.transactions set notes='antes', tags='{casa}' where id=$1", [auto.id]);
  const pix = await add(db, { account: bank, date: on(0, 6), amount: -180000, description: 'PIX ALUGUEL' });
  await match(db);
  await db.query("update public.transactions set notes='depois', tags='{casa,fixo}' where id=$1", [pix.id]);
  await db.query("insert into public.receipts(user_id,transaction_id,name,content_type,size_bytes,path) values ($1,$2,'n.pdf','application/pdf',10,$3)", [A, pix.id, `${A}/n.pdf`]);
  await db.query('delete from public.transactions where id=$1', [pix.id]);
  const line = await one(db, 'select notes, tags from public.transactions where id=$1', [auto.id]);
  assert.deepEqual([line.notes, line.tags], ['antes\ndepois', ['casa', 'fixo']]);
  assert.deepEqual((await q(db, 'select transaction_id from public.receipts')).map((row) => row.transaction_id), [auto.id]);
});

const installments = async (db, cardId, count, rows) => {
  for (const [number, date] of rows) {
    const row = await add(db, { card: cardId, date, amount: -10000, description: 'LOJA EM PARCELAS' });
    await db.query('update public.transactions set installment_number=$2, installment_count=$3 where id=$1', [row.id, number, count]);
  }
};
const monthsOnly = async (db, cardId) => (await q(db, 'select invoice_month::text as month from public.transactions where card_id=$1 order by installment_number', [cardId]))
  .map((row) => row.month?.slice(0, 7) ?? null);

test('parcelas do fim do mês: uma por fatura, também quando só parte delas chegou', async () => {
  const cases = [
    [28, 6, [[1, '2026-11-29'], [2, '2026-12-29'], [3, '2027-01-29'], [4, '2027-02-28'], [5, '2027-03-29'], [6, '2027-04-29']], '2027-01'],
    [30, 6, [[1, '2026-10-31'], [2, '2026-11-30'], [3, '2026-12-31'], [4, '2027-01-31'], [5, '2027-02-28'], [6, '2027-03-31']], '2026-12'],
    [28, 4, [[2, '2027-01-30'], [3, '2027-02-28'], [4, '2027-03-30']], '2027-03'],
    [28, 4, [[3, '2027-02-28'], [4, '2027-03-30']], '2027-04'],
  ];
  for (const [closing, count, rows, first] of cases) {
    const db = await schema();
    const id = await card(db, { closing: null, due: 5 });
    await installments(db, id, count, rows);
    await cycle(db, id, { bankClosing: closing });
    const [year, month] = first.split('-').map(Number);
    const expected = rows.map((_, i) => new Date(Date.UTC(year, month - 1 + i, 1)).toISOString().slice(0, 7));
    assert.deepEqual(await monthsOnly(db, id), expected, `fecha ${closing}, ${JSON.stringify(rows)}`);
  }
});

test('parcela em fatura paga não anda e as seguintes a acompanham, sem duas na mesma fatura', async () => {
  const db = await schema();
  const bank = await account(db);
  const id = await card(db, { closing: null, due: 10 });
  await installments(db, id, 3, [[1, on(3, 4)], [2, on(2, 4)], [3, on(1, 4)]]);
  await cycle(db, id);
  const before = await monthsOnly(db, id);
  const bill = await add(db, { account: bank, date: `${before[0]}-10`, amount: -10000, kind: 'card_payment', description: 'PAGAMENTO DE FATURA' });
  const invoice = (await one(db, 'insert into public.invoices(user_id,card_id,month,amount_cents) values ($1,$2,$3,10000) returning id', [A, id, `${before[0]}-01`])).id;
  await db.query('insert into public.invoice_payments(user_id,invoice_id,transaction_id,amount_cents,paid_on) values ($1,$2,$3,10000,$4)', [A, invoice, bill.id, `${before[0]}-10`]);
  await cycle(db, id, { bankClosing: 5 });
  assert.deepEqual(await monthsOnly(db, id), before);
});

test('o banco oscilando o fechamento não mexe em fatura fechada nem enche o registro de correções', async () => {
  const db = await schema();
  const id = await card(db, { closing: null, due: 10 });
  for (let back = 5; back >= 2; back--) await add(db, { card: id, date: on(back, 4), amount: -5000 });
  await add(db, { card: id, date: on(0, 4), amount: -5000 });
  await cycle(db, id);
  const estimated = await months(db, id);
  await cycle(db, id, { bankClosing: 5 }); // estimativa -> banco: a origem melhorou, o histórico acompanha uma vez
  const fromBank = await months(db, id);
  assert.notDeepEqual(fromBank, estimated);
  const fixes = async () => (await one(db, 'select count(*)::int as n from public.data_fixes')).n;
  const count = await fixes();
  for (const bankClosing of [3, 5, 3, 5]) {
    await cycle(db, id, { bankClosing });
    assert.deepEqual((await months(db, id)).slice(0, 4), fromBank.slice(0, 4));
  }
  assert.equal(await fixes(), count, 'ida e volta não grava linha nova');
  assert.deepEqual(await cycle(db, id), { closing_day: 5, source: 'bank' }, 'o banco sem mandar o dia não vira palpite');
});

test('confirmar uma descrição genérica não apaga o que já tinha sido aprendido', async () => {
  const db = await schema();
  const bank = await account(db);
  const rent = await rule(db, { day: 10, back: 1 });
  await db.query("update public.recurring_rules set match_key='imobiliaria central' where id=$1", [rent]);
  await add(db, { account: bank, date: on(1, 10), amount: -180000, description: 'PIX ENVIADO' });
  await match(db);
  const { id } = await one(db, "select id from public.bank_matches where status='suggested'");
  await asUser(db, A);
  await db.query('select public.accept_bank_match($1)', [id]);
  await asServer(db);
  assert.equal((await one(db, 'select match_key from public.recurring_rules where id=$1', [rent])).match_key, 'imobiliaria central');
});

test('vencimento oficial adiado para o mês seguinte continua na fatura do mês dele', async () => {
  const db = await schema();
  const id = await card(db, { due: 30 });
  const january = await add(db, { card: id, date: '2027-01-10', amount: -10000 });
  await cycle(db, id, { bills: [{ id: 'jan', due: '2027-02-01', closing: '2027-01-23', purchases: [january.external] }] });
  assert.deepEqual(await months(db, id), [['2027-01-10', '2027-01']]);
});

test('desfazer não apaga a categoria escolhida depois do casamento', async () => {
  const db = await schema();
  const bank = await account(db);
  await rule(db, { day: 5, back: 0 });
  const pix = await add(db, { account: bank, date: on(0, 5), amount: -180000, description: 'PIX ALUGUEL', category: 'Sem categoria' });
  await match(db);
  await asUser(db, A);
  await db.query("update public.transactions set category='Trabalho' where id=$1", [pix.id]);
  const { id } = await one(db, 'select id from public.bank_matches');
  await db.query('select public.reject_bank_match($1)', [id]);
  await asServer(db);
  assert.equal((await one(db, 'select category from public.transactions where id=$1', [pix.id])).category, 'Trabalho');
});

test('o patrimônio do dia continua sendo gravado', async () => {
  const db = await schema();
  await db.query("insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,'i','Banco')", [A]);
  await db.query("update public.pluggy_items set last_synced_at=now() where item_id='i'");
  assert.equal((await q(db, 'select 1 from public.net_worth_snapshots where user_id=$1', [A])).length, 1);
});

test('o mês já lançado de novo não impede apagar nem desfazer, e nota e comprovante vão para o que está lá', async () => {
  for (const how of ['apagar o do banco', 'desfazer']) {
    const db = await schema();
    const bank = await account(db);
    const rent = await rule(db, { day: 5, back: 1 });
    const auto = await add(db, { account: bank, date: on(1, 5), amount: -180000, source: 'recurring', rule: rent, description: 'Aluguel', category: 'Moradia' });
    await db.query("update public.transactions set notes='minha nota' where id=$1", [auto.id]);
    await db.query("insert into public.receipts(user_id,transaction_id,name,content_type,size_bytes,path) values ($1,$2,'r.pdf','application/pdf',10,$3)", [A, auto.id, `${A}/r.pdf`]);
    const pix = await add(db, { account: bank, date: on(1, 6), amount: -180000, description: 'PIX ALUGUEL' });
    const other = await add(db, { account: bank, date: on(1, 7), amount: -900, description: 'PADARIA' });
    assert.equal((await match(db)).recurrence_applied, 1);
    // O do banco muda de mês e o app lança o mês sozinho outra vez.
    await asUser(db, A);
    await db.query('update public.transactions set occurred_on=$2 where id=$1', [pix.id, on(2, 28)]);
    await asServer(db);
    const again = await add(db, { account: bank, date: on(1, 5), amount: -180000, source: 'recurring', rule: rent, description: 'Aluguel', category: 'Moradia' });
    await asUser(db, A);
    if (how === 'desfazer') await db.query('select public.reject_bank_match((select id from public.bank_matches))');
    else await db.query('delete from public.transactions where id in ($1,$2)', [pix.id, other.id]);
    await asServer(db);
    assert.deepEqual(await q(db, "select id, notes from public.transactions where source='recurring'"), [{ id: again.id, notes: 'minha nota' }], how);
    assert.equal((await one(db, 'select transaction_id from public.receipts')).transaction_id, again.id, how);
    await db.close();
  }
});
