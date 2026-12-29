// Fatura oficial do banco e encargos, gravados pela chamada que fecha a sincronização. Dados fictícios.
import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';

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
const as = (db, user, role = 'authenticated') => db.exec(`reset role; select set_config('request.jwt.claim.sub','${user}',false); set role ${role};`);
const server = (db) => db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);

const bill = (id, due, extra = {}) => ({ id, due, closing: null, total: 10000, minimum: 1500, charges: [], paid: null, purchases: [], ...extra });

test('a fatura do banco é guardada uma vez, atualizada depois e lida só pelo dono', async () => {
  const db = await schema();
  const card = (await q(db, "insert into public.cards(user_id,name,closing_day,due_day) values ($1,'Cartão',null,30) returning id", [A]))[0].id;
  const settle = async (bills, fees = []) => (await q(db, 'select public.settle_sync($1,$2,$3,$4,$5) as r',
    [A, '[]', JSON.stringify([{ p_card: card, p_bills: bills }]), '[]', JSON.stringify(fees)]))[0].r;
  const stored = () => q(db, 'select id, month::text, due_on::text, total_cents::int, finance_charges, paid_cents::int from public.card_bills order by due_on');

  // Vencimento do dia 30 adiado para 01/02 continua sendo a fatura de janeiro.
  assert.deepEqual((await settle([bill('jan', '2027-02-01', { charges: null }), bill('dez', '2026-12-30')])).errors, []);
  assert.deepEqual((await stored()).map((row) => [row.id, row.month, row.finance_charges, row.paid_cents]),
    [['dez', '2026-12-01', [], null], ['jan', '2027-01-01', null, null]]);
  assert.equal((await q(db, 'select last_bill_due_on::text as d from public.cards'))[0].d, '2027-02-01');

  await settle([bill('dez', '2026-12-30', { paid: 10000, charges: [{ kind: 'iof', amount: 12 }] })]);
  await settle([bill('dez', '2026-12-30')]); // o banco deixou de mandar o pagamento: o que disse antes fica
  const [december] = await stored();
  assert.deepEqual([december.paid_cents, (await stored()).length], [10000, 2]);

  await as(db, A);
  assert.equal((await q(db, 'select 1 from public.card_bills')).length, 2);
  await assert.rejects(() => db.query('delete from public.card_bills'), /permission denied/);
  await assert.rejects(() => db.query("select public.save_card_bills($1,$2,'[]')", [A, card]), /permission denied/);
  await as(db, B);
  assert.equal((await q(db, 'select 1 from public.card_bills')).length, 0);
  await server(db);
  await db.query('delete from public.cards where id=$1', [card]);
  assert.equal((await stored()).length, 0);
});

test('o encargo que o banco classifica é marcado só no lançamento do próprio usuário vindo do banco', async () => {
  const db = await schema();
  const add = async (user, external, source = 'pluggy') => {
    const account = (await q(db, "insert into public.accounts(user_id,name) values ($1,'Banco') returning id", [user]))[0].id;
    await db.query(`insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status,source,external_id)
      values ($1,$2,'2026-12-01','TARIFA',-100,'expense','Casa','confirmed',$3,$4)`, [user, account, source, external]);
  };
  await add(A, 't1');
  await add(A, 't2', 'ofx');
  await add(B, 't1');
  const fees = JSON.stringify([{ external_id: 't1', kind: 'fee' }, { external_id: 't2', kind: 'fee' }]);
  await db.query("select public.settle_sync($1,'[]','[]','[]',$2)", [A, fees]);
  assert.deepEqual((await q(db, 'select user_id, external_id, bank_fee from public.transactions order by 1, 2')).map((row) => [row.user_id === A, row.external_id, row.bank_fee]),
    [[true, 't1', 'fee'], [true, 't2', null], [false, 't1', null]]);
});
