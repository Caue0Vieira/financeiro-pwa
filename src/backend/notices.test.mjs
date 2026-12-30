// A leitura da lista do sininho pelo app (30 por vez, não lidas, marcar) e a da demonstração. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';
import { supabaseNotices } from './notices.ts';
import { demoNotices } from './demoNotices.ts';

async function app(t, options) {
  const supabase = await mockSupabase(options);
  t.after(() => supabase.db.close());
  const db = createClient('http://supabase.ficticio', 'publica-ficticia', {
    auth: { persistSession: false, autoRefreshToken: false }, db: { retry: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        return supabase.fetch(new URL(request.url), request.method, request.headers, await request.text());
      },
    },
  });
  return { supabase, notices: supabaseNotices(db) };
}

/** Every page, one after the other. */
async function readAll(notices) {
  const pages = [];
  let next;
  do {
    const page = await notices.list(next);
    pages.push(page.items);
    next = page.next;
    assert.ok(pages.length < 20, 'a leitura termina');
  } while (next);
  return pages;
}

/** The same behaviour is expected of the real reading and of the demo. */
async function behaves(notices, total) {
  const first = await notices.list();
  assert.ok(first.next);
  const pages = await readAll(notices);
  assert.equal(pages.length, 2);
  const all = pages.flat();
  assert.equal(all.length, total);
  assert.equal(new Set(all.map(({ id }) => id)).size, total, 'nenhum repetido entre as páginas');
  assert.deepEqual(all.map(({ id }) => Number(id)), all.map(({ id }) => Number(id)).sort((a, b) => b - a), 'mais novos primeiro');
  const unread = await notices.unread();
  const target = all.find(({ read }) => !read);
  await notices.markRead(target.ids ?? [target.id]);
  assert.equal(await notices.unread(), unread - 1);
  assert.equal((await notices.list()).items.find(({ id }) => id === target.id).read, true);
  await notices.markAllRead();
  assert.equal(await notices.unread(), 0);
  return first;
}

test('o app lê 30 por vez, conta as não lidas e marca; a memória sem título não aparece', async (t) => {
  const { supabase, notices } = await app(t);
  await supabase.query(`insert into public.notices(user_id,kind,ref,title,body,url)
    select $1, 'bill_due', 'ref' || n, case when n % 8 <> 0 then 'Conta ' || n end, 'Texto ficticio', '/?abrir=commitments' from generate_series(1, 40) n`, [owner]);
  assert.equal(await notices.unread(), 35);
  const { items } = await behaves(notices, 35);
  assert.deepEqual({ ...items[0], id: undefined, createdAt: undefined }, {
    id: undefined, createdAt: undefined, kind: 'bill_due', title: 'Conta 39', body: 'Texto ficticio', url: '/?abrir=commitments', read: false,
  });
  assert.equal((await supabase.query('select count(*)::int as n from public.notices where title is null and read_at is not null'))[0].n, 0);
  assert.deepEqual(supabase.failures, []);
});

test('sem a migration a lista vem vazia, sem erro', async (t) => {
  const { notices } = await app(t, { until: '20261230110000' });
  assert.deepEqual(await notices.list(), { items: [], next: undefined });
  assert.equal(await notices.unread(), 0);
  await notices.markRead(['1']);
  await notices.markAllRead();
});

test('a demonstração se comporta igual', async () => {
  const first = await behaves(demoNotices(), 39);
  assert.equal(first.items.filter(({ read }) => !read).length, 4);
  assert.equal(first.items[0].title, 'O banco parou de informar 7 investimentos');
  assert.deepEqual(await demoNotices([]).list(), { items: [], next: undefined });
});

/** As the Worker saves them: one row per investment, all with the same text. Oldest first. */
const silentText = 'O banco parou de informar um investimento';
const save = (supabase, kind, count, at, { read = 0, tag = at } = {}) => supabase.query(
  `insert into public.notices(user_id,kind,ref,title,body,url,created_at,read_at)
   select $1, $2, $5 || ':' || n, $6, 'Texto ficticio', '/?abrir=investments', $3::timestamptz, case when n <= $7::int then now() end from generate_series(1, $4::int) n`,
  [owner, kind, at, count, tag, kind === 'investment_silent' ? silentText : 'Outro aviso', read]);
const silentOf = (items) => items.filter(({ kind }) => kind === 'investment_silent');

test('sete investimentos já gravados viram um aviso, que conta um e marca os sete', async (t) => {
  const { supabase, notices } = await app(t);
  await save(supabase, 'investment_silent', 7, '2026-12-30T14:00:00Z');
  await save(supabase, 'large_expense', 2, '2026-12-30T14:00:00Z');
  assert.equal(await notices.unread(), 3);
  const { items, next } = await notices.list();
  assert.equal(next, undefined);
  assert.equal(items.length, 3);
  const [joined] = silentOf(items);
  assert.equal(joined.title, 'O banco parou de informar 7 investimentos');
  assert.equal(joined.url, '/?abrir=investments');
  assert.equal(joined.ids.length, 7);
  await notices.markRead(joined.ids);
  assert.equal(await notices.unread(), 2);
  assert.equal(silentOf((await notices.list()).items)[0].read, true);
  // Nothing was deleted nor rewritten: seven rows, with the text they had.
  assert.deepEqual(await supabase.query("select count(*)::int as n, count(read_at)::int as lidas, min(title) as titulo from public.notices where kind = 'investment_silent'"),
    [{ n: 7, lidas: 7, titulo: silentText }]);
  assert.deepEqual(supabase.failures, []);
});

test('lidos e não lidos juntos: um aviso não lido, que conta um', async (t) => {
  const { supabase, notices } = await app(t);
  await save(supabase, 'investment_silent', 7, '2026-12-30T14:00:00Z', { read: 4 });
  assert.equal(await notices.unread(), 1);
  const { items } = await notices.list();
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'O banco parou de informar 7 investimentos');
  assert.equal(items[0].read, false);
  await notices.markRead(items[0].ids);
  assert.equal(await notices.unread(), 0);
  assert.equal((await notices.list()).items[0].read, true);
});

test('o que some depois não fica escondido como lido, no mesmo dia ou em outro', async (t) => {
  const { supabase, notices } = await app(t);
  await save(supabase, 'investment_silent', 7, '2026-12-30T14:00:00Z', { read: 7 });
  // 23h30 de São Paulo do mesmo dia, já dia 31 no relógio do servidor.
  await save(supabase, 'investment_silent', 1, '2026-12-31T02:30:00Z');
  assert.equal(await notices.unread(), 1);
  let { items } = await notices.list();
  assert.deepEqual(items.map(({ title, read }) => [title, read]), [['O banco parou de informar 8 investimentos', false]]);
  await notices.markRead(items[0].ids);
  await save(supabase, 'investment_silent', 1, '2026-12-31T14:00:00Z');
  assert.equal(await notices.unread(), 1);
  ({ items } = await notices.list());
  assert.deepEqual(items.map(({ title, read }) => [title, read]), [[silentText, false], ['O banco parou de informar 8 investimentos', true]]);
});

test('grupo cortado entre páginas: inteiro na primeira, sem repetir nem pular os outros', async (t) => {
  const { supabase, notices } = await app(t);
  await save(supabase, 'large_expense', 5, '2026-12-29T14:00:00Z');
  await save(supabase, 'investment_silent', 4, '2026-12-30T12:00:00Z', { tag: 'a' });
  await save(supabase, 'large_expense', 2, '2026-12-30T13:00:00Z');
  await save(supabase, 'investment_silent', 3, '2026-12-30T14:00:00Z', { tag: 'b' });
  await save(supabase, 'bill_due', 26, '2026-12-30T15:00:00Z');
  // The first page ends inside the group: 26 bills, 3 of the investments and one expense.
  const pages = await readAll(notices);
  assert.equal(pages.length, 2);
  const [joined] = silentOf(pages[0]);
  assert.equal(joined.title, 'O banco parou de informar 7 investimentos');
  assert.equal(silentOf(pages[1]).length, 0);
  const all = pages.flat();
  assert.equal(all.length, 26 + 1 + 2 + 5);
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length);
  assert.equal(await notices.unread(), all.length);
});

test('grupo maior que uma página: a seguinte não vem vazia', async (t) => {
  const { supabase, notices } = await app(t);
  await save(supabase, 'bill_due', 3, '2026-12-29T14:00:00Z');
  await save(supabase, 'investment_silent', 95, '2026-12-30T14:00:00Z');
  const pages = await readAll(notices);
  assert.deepEqual(pages.map(({ length }) => length), [1, 3]);
  assert.equal(pages[0][0].ids.length, 95);
});
