// Gravação de preferências e do nome contra o banco de mentira: pedido atrasado ou cancelado. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, createSupabaseService, url } from './fakePanel.mjs';
import { owner } from '../../supabase/mockRest.mjs';
import { defaultPreferences } from '../notices.ts';

const endpoint = 'https://push.example.test/aparelho';
const keys = { endpoint, p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) };
/** A server that never answers writes to `table` while `stuck` is on; only cancelling ends them. */
const silent = (state) => (target, request, answer) => (state.stuck && request.method !== 'GET' && target.pathname.endsWith(state.stuck)
  ? new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)))
  : answer());

test('changing preferences never brings a removed subscription back', async () => {
  const { mock, restore } = await browser();
  try {
    const { push } = createSupabaseService(url, 'anon-ficticia');
    await push.save(keys, defaultPreferences);
    await push.update(endpoint, { ...defaultPreferences, billDue: false });
    assert.equal((await push.preferences(endpoint)).billDue, false);
    await push.remove(endpoint);
    await assert.rejects(push.update(endpoint, defaultPreferences));
    assert.equal(await push.preferences(endpoint), null);
  } finally {
    restore();
    await mock.db.close();
  }
});

test('a cancelled write is really cancelled, for preferences and for the name', async () => {
  const state = {};
  const { mock, restore } = await browser(silent(state));
  try {
    await mock.query("insert into public.profiles(user_id, name) values ($1, 'Pessoa Ficticia')", [owner]);
    const service = createSupabaseService(url, 'anon-ficticia');
    await service.push.save(keys, defaultPreferences);
    for (const [table, write] of [
      ['push_subscriptions', (signal) => service.push.update(endpoint, { ...defaultPreferences, budget: false }, signal)],
      ['profiles', (signal) => service.saveProfile('Nome Novo', undefined, signal)],
    ]) {
      state.stuck = table;
      const request = new AbortController();
      const writing = assert.rejects(write(request.signal));
      setTimeout(() => request.abort(), 100);
      await writing;
    }
    state.stuck = undefined;
    const late = new AbortController();
    late.abort();
    await assert.rejects(service.saveProfile('Outro Nome', undefined, late.signal));
    assert.equal((await service.push.preferences(endpoint)).budget, true);
    assert.equal((await mock.query('select name from public.profiles where user_id = $1', [owner]))[0].name, 'Pessoa Ficticia');
  } finally {
    restore();
    await mock.db.close();
  }
});

test('a photo saved without a name keeps the stored one', async () => {
  const { mock, restore } = await browser();
  try {
    await mock.query("insert into public.profiles(user_id, name) values ($1, 'Pessoa Ficticia')", [owner]);
    await createSupabaseService(url, 'anon-ficticia').saveProfile(undefined, null);
    const [row] = await mock.query('select name, avatar_path from public.profiles where user_id = $1', [owner]);
    assert.deepEqual(row, { name: 'Pessoa Ficticia', avatar_path: null });
  } finally {
    restore();
    await mock.db.close();
  }
});
