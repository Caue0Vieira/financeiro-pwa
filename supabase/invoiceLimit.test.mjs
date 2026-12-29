// Fatura em que o banco cobra mais que a soma das compras: até onde dá para ligar um pagamento. Dados fictícios.
import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const PURCHASES = 128437;
const BANK = 133510;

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

// Last month, so the payments are in the past and within the window match_bank_data looks at.
const now = new Date();
const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
const on = (day) => `${month}-${String(day).padStart(2, '0')}`;
const first = on(1);

let entry = 0;
async function add(db, fields) {
  const row = { user_id: A, account_id: null, card_id: null, kind: 'expense', category: 'Casa', status: 'confirmed', source: 'pluggy',
    invoice_month: null, description: 'Compra', external_id: `ext-${++entry}`, ...fields };
  const keys = Object.keys(row);
  return (await one(db, `insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning id`, keys.map((k) => row[k]))).id;
}

/** A card with R$ 1.284,37 of purchases in the month and, unless `bank` is null, the bank's bill. */
async function world({ bank = BANK } = {}) {
  const db = await schema();
  const account = (await one(db, "insert into public.accounts(user_id,name) values ($1,'Banco Ficticio') returning id", [A])).id;
  const card = (await one(db, "insert into public.cards(user_id,name,closing_day,due_day) values ($1,'Cartão',3,10) returning id", [A])).id;
  await add(db, { card_id: card, occurred_on: on(2), amount_cents: -PURCHASES, invoice_month: first });
  const bill = (id, total, due) => db.query(`insert into public.card_bills(user_id,card_id,id,month,due_on,total_cents) values ($1,$2,$3,$4,$5,$6)`,
    [A, card, id, first, due, total]);
  if (bank !== null) await bill('fatura', bank, on(10));
  const pay = (cents, day = 9) => add(db, { account_id: account, occurred_on: on(day), amount_cents: -cents, kind: 'card_payment', category: 'Pagamento de fatura', description: 'Pagamento de fatura' });
  const settle = async (payment, cents) => { await asUser(db, A); try { await db.query('select public.settle_invoice($1,$2,$3,$4)', [payment, card, first, cents]); } finally { await asServer(db); } };
  const linked = async () => Number((await one(db, 'select coalesce(sum(amount_cents),0) as sum from public.invoice_payments')).sum);
  const payment = async (id) => one(db, 'select kind, allocated_amount_cents::int as allocated from public.transactions where id = $1', [id]);
  const match = async () => (await one(db, 'select public.match_bank_data($1,true) as r', [A])).r;
  const matches = () => q(db, 'select id, status, reason from public.bank_matches order by created_at');
  return { db, account, card, bill, pay, settle, linked, payment, match, matches };
}

test('linked by hand up to the bank total, not a cent more, and the rest of a bigger payment stays free', async () => {
  const w = await world();
  const big = await w.pay(200000);
  await assert.rejects(w.settle(big, BANK + 1), /exceeds remaining invoice balance/);
  await w.settle(big, BANK);
  assert.equal(await w.linked(), BANK);
  assert.deepEqual(await w.payment(big), { kind: 'card_payment', allocated: BANK });
  await assert.rejects(w.settle(big, 1), /exceeds remaining invoice balance/);
});

test('two payments add up to the bank total', async () => {
  const w = await world();
  await w.settle(await w.pay(PURCHASES, 8), PURCHASES);
  const rest = await w.pay(BANK - PURCHASES + 1000, 9);
  await assert.rejects(w.settle(rest, BANK - PURCHASES + 1), /exceeds remaining invoice balance/);
  await w.settle(rest, BANK - PURCHASES);
  assert.equal(await w.linked(), BANK);
});

test('a payment linked before the bank said its total is completed with what it still has free', async () => {
  const w = await world({ bank: null });
  const payment = await w.pay(BANK);
  await assert.rejects(w.settle(payment, BANK), /exceeds remaining invoice balance/);
  await w.settle(payment, PURCHASES);
  await w.bill('fatura', BANK, on(10));
  await w.settle(payment, BANK - PURCHASES);
  assert.deepEqual(await w.payment(payment), { kind: 'card_payment', allocated: BANK });
});

test("the bank's total is recognised by itself, and undoing it gives everything back", async () => {
  const w = await world();
  const payment = await w.pay(BANK);
  assert.equal((await w.match()).invoice_applied, 1);
  assert.equal(await w.linked(), BANK);
  const [applied] = await w.matches();
  assert.equal(applied.reason, 'total');
  await asUser(w.db, A);
  await w.db.query('select public.reject_bank_match($1)', [applied.id]);
  await asServer(w.db);
  assert.equal(await w.linked(), 0);
  assert.deepEqual(await w.payment(payment), { kind: 'card_payment', allocated: null });
  assert.equal((await q(w.db, 'select 1 from public.invoices')).length, 0);
  // Refused stays refused.
  assert.equal((await w.match()).invoice_applied, 0);
});

test('a payment of the purchases alone is still recognised, and only that much is linked', async () => {
  const w = await world();
  await w.pay(PURCHASES);
  assert.equal((await w.match()).invoice_applied, 1);
  assert.equal(await w.linked(), PURCHASES);
});

test('a near value is asked and, confirmed, links what was paid', async () => {
  const w = await world();
  await w.pay(BANK - 1000);
  assert.equal((await w.match()).invoice_suggested, 1);
  const [asked] = await w.matches();
  await asUser(w.db, A);
  await w.db.query('select public.accept_bank_match($1)', [asked.id]);
  await asServer(w.db);
  assert.equal(await w.linked(), BANK - 1000);
});

test('without a bank bill, or with a smaller one, the limit is still the purchases', async () => {
  for (const bank of [null, PURCHASES - 5000]) {
    const w = await world({ bank });
    const payment = await w.pay(BANK);
    await assert.rejects(w.settle(payment, PURCHASES + 1), /exceeds remaining invoice balance/);
    await w.settle(payment, PURCHASES);
    assert.equal(await w.linked(), PURCHASES);
  }
});

test('with two bills in the month the one due last counts, and only the owner learns the limit', async () => {
  const w = await world();
  await w.bill('complemento', BANK + 700, on(20));
  const limit = async (user) => {
    await asUser(w.db, user);
    try {
      return Number((await one(w.db, 'select public.invoice_link_limit($1,$2) as r', [w.card, first])).r);
    } finally {
      await asServer(w.db);
    }
  };
  assert.equal(await limit(A), BANK + 700);
  assert.equal(await limit(B), 0);
  await asUser(w.db, A);
  await assert.rejects(w.db.query('select finance_private.invoice_link_limit($1,$2,$3)', [A, w.card, first]), /permission denied/);
  await w.db.exec('reset role; set role anon;');
  await assert.rejects(w.db.query('select public.invoice_link_limit($1,$2)', [w.card, first]), /permission denied/);
  await asServer(w.db);
});
