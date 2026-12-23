import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';

// Migration 20261223180000_net_worth_bank_problems: daily net worth and since when a connection fails.
test('each sync stores the net worth of the day, and a failing connection keeps when it started', async () => {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
    grant usage on schema storage to authenticated; grant all on storage.objects to authenticated;
  `);
  const migrations = new URL('./migrations/', import.meta.url);
  for (const filename of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(filename, migrations), 'utf8');
    await db.exec(sql.replace('create extension if not exists pgcrypto;', ''));
  }
  const [ana, bia] = ['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b2'];
  for (const id of [ana, bia]) await db.query('insert into auth.users(id) values ($1)', [id]);
  const item = '11111111-1111-4111-8111-111111111111';
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  await db.query("insert into public.pluggy_items(user_id, item_id, connector_name, status) values ($1,$2,'Banco Fictício','UPDATED')", [ana, item]);
  const account = (await one("insert into public.accounts(user_id, name) values ($1,'Banco Fictício') returning id", [ana])).id;
  const newCard = (name, extra = '') => one(`insert into public.cards(user_id, name, bill_balance_cents${extra && ', archived'}) values ($1,$2,10000${extra}) returning id`, [ana, name]);
  const card = (await newCard('Conectado')).id;
  await newCard('Desconectado');
  const old = (await newCard('Arquivado', ', true')).id;
  await db.query("insert into public.pluggy_accounts(pluggy_account_id, user_id, item_id, account_id, balance_cents) values ('conta',$1,$2,$3,50000)", [ana, item, account]);
  for (const [name, id] of [['cartao', card], ['antigo', old]]) await db.query('insert into public.pluggy_accounts(pluggy_account_id, user_id, item_id, card_id) values ($1,$2,$3,$4)', [name, ana, item, id]);
  await db.query("insert into public.investments(user_id, name, value_cents, as_of) values ($1,'CDB',100000,'2026-12-01')", [ana]);

  const today = (await one("select (now() at time zone 'America/Sao_Paulo')::date::text as day")).day;
  const stored = async () => (await db.query('select snapshot_on::text as day, accounts_cents::int as accounts, investments_cents::int as investments, cards_cents::int as cards from public.net_worth_snapshots')).rows;
  assert.deepEqual(await stored(), []);
  await db.query('update public.pluggy_items set last_synced_at = now() where item_id = $1', [item]);
  assert.deepEqual(await stored(), [{ day: today, accounts: 50000, investments: 100000, cards: 10000 }], 'only the active connected card counts');
  await db.query('update public.investments set value_cents = 120000');
  await db.query('update public.pluggy_items set investments_synced_at = now() where item_id = $1', [item]);
  assert.deepEqual(await stored(), [{ day: today, accounts: 50000, investments: 120000, cards: 10000 }], 'the same day is updated');

  const since = async (status) => {
    await db.query('update public.pluggy_items set status = $1 where item_id = $2', [status, item]);
    return (await one('select problem_since as at from public.pluggy_items')).at?.getTime() ?? null;
  };
  assert.equal(await since('UPDATED'), null);
  const start = await since('OUTDATED');
  assert.ok(start);
  assert.equal(await since('UPDATING'), start);
  assert.equal(await since('LOGIN_ERROR'), start);
  assert.equal(await since('UPDATED'), null);

  // A failure to store the day never undoes the sync.
  await db.exec('alter table public.net_worth_snapshots rename to hidden');
  await db.query("update public.pluggy_items set last_synced_at = '2026-12-01'");
  assert.equal((await one("select last_synced_at::date::text as day from public.pluggy_items")).day, '2026-12-01');
  await db.exec('alter table public.hidden rename to net_worth_snapshots');

  // The owner only reads; the others see nothing.
  const as = (user) => db.exec(`reset role; select set_config('request.jwt.claim.sub','${user}',false); set role authenticated;`);
  await as(ana);
  assert.equal((await stored()).length, 1);
  await assert.rejects(db.query('update public.net_worth_snapshots set cards_cents = 0'), /permission denied/);
  await assert.rejects(db.query('select public.record_net_worth($1)', [ana]), /permission denied/);
  await as(bia);
  assert.deepEqual(await stored(), []);
  await db.close();
});
