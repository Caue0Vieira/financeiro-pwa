// Sininho: só o dono lê e marca os próprios avisos, ninguém pela conta cria ou altera texto, a limpeza não
// esquece o que já foi avisado e o que foi ao celular antes da migration não volta como novidade. Dados fictícios.
import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const migration = '20261230110000_notices.sql';

const as = async (db, user) => db.exec(`reset role; select set_config('request.jwt.claim.sub','${user ?? ''}',false); set role ${user ? 'authenticated' : 'anon'};`);
const asServer = async (db) => db.exec(`reset role; select set_config('request.jwt.claim.sub','',false); set role service_role;`);
const asAdmin = async (db) => db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

/** `before` runs with the schema as it was before the bell's migration, with the two accounts. */
async function schema(before) {
  const db = new PGlite();
  // Como no Supabase: tabela nova nasce liberada para anon e authenticated, e a migration é que tem de fechar.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,anon,service_role; grant execute on function auth.uid() to authenticated,anon,service_role;
    grant usage on schema public to authenticated,anon,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
  `);
  const dir = new URL('./migrations/', import.meta.url);
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) {
    if (name === migration) {
      await db.query('insert into auth.users(id) values ($1),($2)', [A, B]);
      await db.exec(`alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
        alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`);
      await before?.(db);
    }
    await db.exec((await readFile(new URL(name, dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
  await db.exec('grant all on all tables in schema public to service_role;');
  return db;
}

const add = (db, user, ref, title = 'Conta a vencer', created = null) => db.query(
  `insert into public.notices(user_id,kind,ref,title,body,url,created_at) values ($1,'bill_due',$2,$3,'Energia: R$ 1,00.','/?abrir=commitments',coalesce($4::timestamptz, now()))
   on conflict (user_id,kind,ref) do nothing`, [user, ref, title, created]);

test('só o dono lê e marca; a conta não cria, não altera texto e não apaga', async () => {
  const db = await schema();
  await asServer(db);
  await add(db, A, 'luz');
  await add(db, A, 'agua');
  await add(db, A, 'memoria', null);
  await add(db, B, 'gas');

  await as(db, B);
  assert.deepEqual((await rows(db, 'select ref from public.notices')).map((r) => r.ref), ['gas'], 'B vê só o dela');
  assert.deepEqual(await rows(db, 'update public.notices set read_at=now() where user_id=$1 returning ref', [A]), [], 'B não marca o de A');
  assert.deepEqual((await rows(db, 'update public.notices set read_at=now() returning ref')).map((r) => r.ref), ['gas'], '"marcar todas" fica na própria conta');

  await as(db, A);
  assert.deepEqual((await rows(db, 'select ref from public.notices order by ref')).map((r) => r.ref), ['agua', 'luz'], 'a memória sem título não aparece');
  assert.equal((await rows(db, 'select count(*)::int n from public.notices where read_at is null'))[0].n, 2, 'B não mexeu nos de A');
  assert.equal((await rows(db, "update public.notices set read_at=now() where ref='luz' returning ref")).length, 1);
  assert.equal((await rows(db, 'update public.notices set read_at=now() where read_at is null returning ref')).length, 1);
  for (const sql of [
    "update public.notices set title='outro'", "update public.notices set body='outro'", "update public.notices set url='/?abrir=home'",
    `update public.notices set user_id='${B}'`, 'delete from public.notices',
    `insert into public.notices(user_id,kind,ref,title) values ('${A}','bill_due','meu','x')`,
    'select * from public.notice_preferences', 'select * from public.notice_audience()', 'select public.prune_notices()',
  ]) await assert.rejects(() => db.query(sql), /permission denied/, sql);

  await as(db, null);
  for (const sql of ['select * from public.notices', 'update public.notices set read_at=now()', 'select * from public.notice_audience()']) {
    await assert.rejects(() => db.query(sql), /permission denied/, `anon: ${sql}`);
  }
  await db.close();
});

test('o que já foi ao celular não volta como novidade, e as linhas de diagnóstico ficam como estão', async () => {
  const db = await schema(async (before) => {
    await before.query(`insert into public.notification_log(user_id,kind,ref) values
      ($1,'bill_due','luz'), ($1,'diag_invest','000 inicio'), ($1,'diag_faturas','001 ficticio')`, [A]);
  });
  await asAdmin(db);
  assert.deepEqual(await rows(db, 'select kind, ref, title from public.notices'), [{ kind: 'bill_due', ref: 'luz', title: null }]);
  assert.equal((await rows(db, "select count(*)::int n from public.notification_log where kind like 'diag%'"))[0].n, 2);
  await asServer(db);
  await add(db, A, 'luz');
  await as(db, A);
  assert.deepEqual(await rows(db, 'select * from public.notices'), [], 'nem a memória nem o diagnóstico aparecem');
  await db.close();
});

test('a limpeza de 90 dias tira da lista e apaga o texto, mas não esquece', async () => {
  const db = await schema();
  await asServer(db);
  await add(db, A, 'velho', 'Conta a vencer', '2026-09-01T12:00:00Z');
  await add(db, A, 'novo', 'Conta a vencer', '2026-12-01T12:00:00Z');
  await db.query("select public.prune_notices('2026-12-30T12:00:00Z')");
  await add(db, A, 'velho');
  assert.deepEqual(await rows(db, 'select ref, title, body, url from public.notices order by ref'), [
    { ref: 'novo', title: 'Conta a vencer', body: 'Energia: R$ 1,00.', url: '/?abrir=commitments' },
    { ref: 'velho', title: null, body: null, url: null },
  ]);
  await db.close();
});

test('o destino é sempre uma tela do app: nada de endereço de fora nem parâmetro solto', async () => {
  const db = await schema();
  await asServer(db);
  const save = (url) => db.query("insert into public.notices(user_id,kind,ref,title,url) values ($1,'bill_due',gen_random_uuid()::text,'x',$2)", [A, url]);
  const card = '00000000-0000-4000-8000-0000000000a1';
  for (const url of ['/?abrir=home', `/?abrir=commitments&cartao=${card}&mes=2027-01`, '/?abrir=analytics&aba=resumos']) await save(url);
  for (const url of [
    'https://exemplo.invalid/?abrir=home', '//exemplo.invalid', '/outra', '/?abrir=home&ir=https://exemplo.invalid',
    `/?abrir=home&cartao=${card}&mes=2027-01`, '/?abrir=commitments&cartao=x&mes=2027-01', `/?abrir=commitments&cartao=${card}&mes=2027-13`,
    '/?abrir=commitments&aba=resumos', '/?abrir=analytics&aba=resumos&x=1', '/?abrir=home\nhttps://exemplo.invalid',
  ]) await assert.rejects(() => save(url), /violates check constraint/, url);
  await db.close();
});

test('quem tem lista: toda conta, com as escolhas de cada aparelho e a última salva', async () => {
  const insert = `insert into public.push_subscriptions(endpoint,p256dh,auth,preferences) values ($1,'${'B'.repeat(87)}','${'C'.repeat(22)}',$2)`;
  const db = await schema(async (before) => {
    await as(before, A);
    await before.query(insert, ['https://push.example/antigo', '{"budget":false}']);
    await asAdmin(before);
  });
  const audience = async () => {
    await asServer(db);
    return Object.fromEntries((await rows(db, 'select * from public.notice_audience()')).map((r) => [r.user_id, [r.preferences, r.last_choice]]));
  };
  assert.deepEqual(await audience(), { [A]: [[{ budget: false }], { budget: false }], [B]: [[], null] });
  await as(db, A);
  await db.query(insert, ['https://push.example/novo', '{"billDue":false}']);
  assert.equal((await audience())[A][0].length, 2);
  await as(db, A);
  await db.query("update public.push_subscriptions set preferences='{\"billDue\":false,\"budget\":false}' where endpoint like '%novo'");
  await db.query('delete from public.push_subscriptions');
  assert.deepEqual((await audience())[A], [[], { billDue: false, budget: false }], 'sem aparelho, a última escolha continua guardada');
  assert.deepEqual(Object.keys(Object.fromEntries((await rows(db, 'select * from public.notice_audience($1)', [B])).map((r) => [r.user_id, 1]))), [B]);
  await asAdmin(db);
  await db.query('delete from auth.users where id=$1', [A]);
  assert.equal((await rows(db, 'select count(*)::int n from public.notice_preferences'))[0].n, 0, 'apagar a conta leva junto');
  await db.close();
});
