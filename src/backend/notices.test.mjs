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

/** The same behaviour is expected of the real reading and of the demo. */
async function behaves(notices, total) {
  const first = await notices.list();
  assert.equal(first.items.length, 30);
  assert.equal(first.more, true);
  const rest = await notices.list(first.items.at(-1).id);
  assert.equal(rest.items.length, total - 30);
  assert.equal(rest.more, false);
  const all = [...first.items, ...rest.items];
  assert.equal(new Set(all.map(({ id }) => id)).size, total, 'nenhum repetido entre as páginas');
  assert.deepEqual(all.map(({ id }) => Number(id)), all.map(({ id }) => Number(id)).sort((a, b) => b - a), 'mais novos primeiro');
  const unread = await notices.unread();
  const target = all.find(({ read }) => !read);
  await notices.markRead(target.id);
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
  assert.deepEqual(await notices.list(), { items: [], more: false });
  assert.equal(await notices.unread(), 0);
  await notices.markRead('1');
  await notices.markAllRead();
});

test('a demonstração se comporta igual', async () => {
  const first = await behaves(demoNotices(), 38);
  assert.equal(first.items.filter(({ read }) => !read).length, 3);
  assert.deepEqual(await demoNotices([]).list(), { items: [], more: false });
});
