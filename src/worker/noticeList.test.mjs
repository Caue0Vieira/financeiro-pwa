// Sininho no Worker: o que runNotices guarda na lista, com aparelho, sem aparelho e com falhas. Banco em
// memória com as migrations reais (supabase/mockRest.mjs), serviço de push de mentira. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';
import { pruneLog, runNotices, SubrequestBudget } from './notifications.ts';
import { toBase64Url } from './webpush.ts';
import { listedNotices } from '../notices.ts';

const other = '00000000-0000-4000-8000-000000000002';
// 30/12/2026, 12h em São Paulo.
const noon = new Date('2026-12-30T15:00:00Z');
const phone = 'https://fcm.googleapis.com/fcm/send/celular';
const laptop = 'https://updates.push.services.mozilla.com/wpush/v2/notebook';

const vapid = await (async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), privateKey: d, subject: 'https://app.example' };
})();

/** Database with one bill due tomorrow and one category over its limit for `owner`. */
async function setup(t, options) {
  const supabase = await mockSupabase(options);
  const realFetch = globalThis.fetch;
  const env = { supabase, pushes: [], pushStatus: 201, broken: () => false, requests: [] };
  globalThis.fetch = async (url) => {
    env.pushes.push(String(url));
    return new Response(null, { status: env.pushStatus });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    return supabase.db.close();
  });
  const db = createClient('http://supabase.ficticio', 'service-ficticia', {
    auth: { persistSession: false, autoRefreshToken: false }, db: { retry: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        env.requests.push(`${request.method} ${url.pathname}`);
        if (env.broken(url, request.method)) return Response.json({ message: 'falha ficticia' }, { status: 500 });
        return supabase.fetch(url, request.method, request.headers, await request.text());
      },
    },
  });
  env.sql = supabase.query;
  await env.sql('insert into auth.users(id) values ($1)', [other]);
  const [account] = await env.sql("insert into public.accounts(user_id,name) values ($1,'Banco') returning id", [owner]);
  await env.sql(`insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status)
    values ($1,$2,'2026-12-31','Energia',-16340,'expense','Casa','planned'), ($1,$2,'2026-12-10','Feira',-70000,'expense','Alimentação','confirmed')`, [owner, account.id]);
  await env.sql("insert into public.category_budgets(user_id,category,amount_cents) values ($1,'Alimentação',60000)", [owner]);
  env.account = account.id;
  env.device = async (endpoint, preferences = {}) => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    await env.sql('insert into public.push_subscriptions(user_id,endpoint,p256dh,auth,preferences) values ($1,$2,$3,$4,$5)',
      [owner, endpoint, toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), toBase64Url(new Uint8Array(16).fill(7)), JSON.stringify(preferences)]);
  };
  /** One cron pass, with the list filled afterwards when nobody is subscribed (as index.ts does). */
  env.run = async (more = {}) => {
    const result = await runNotices(db, new SubrequestBudget(45), more.keys === undefined ? vapid : more.keys, { now: noon, ...more });
    await result.list?.();
    return result;
  };
  env.db = db;
  env.listed = async (user = owner) => (await env.sql(
    'select kind, title from public.notices where user_id=$1 and title is not null order by kind, title', [user])).map((row) => `${row.kind}: ${row.title}`);
  env.logged = async () => (await env.sql('select count(*)::int as n from public.notification_log'))[0].n;
  return env;
}

const expected = ['bill_due: Conta a vencer', 'budget: Alimentação: limite ultrapassado'];

test('sem nenhum aparelho a lista enche, cada aviso uma vez, e o 80% não repete o 100%', async (t) => {
  const env = await setup(t);
  const result = await env.run();
  assert.equal(result.idle, true);
  assert.deepEqual(await env.listed(), expected);
  assert.deepEqual(await env.listed(other), []);
  await env.run();
  await env.run({ keys: null });
  assert.deepEqual(await env.listed(), expected);
  assert.equal(env.pushes.length, 0);
  assert.equal((await env.sql("select count(*)::int as n from public.notices where kind='budget'"))[0].n, 2, 'o 80% fica só na memória');
  const [bill] = await env.sql("select body, url, read_at from public.notices where kind='bill_due'");
  assert.match(bill.body, /^Energia: R\$\s163,40, vence em 31\/12\.$/);
  assert.equal(bill.url, '/?abrir=commitments');
  assert.equal(bill.read_at, null);
  assert.deepEqual(env.supabase.failures, []);
});

test('com dois aparelhos cada um recebe o push e a lista tem um só de cada', async (t) => {
  const env = await setup(t);
  await env.device(phone);
  await env.device(laptop);
  const result = await env.run();
  assert.equal(result.idle, false);
  assert.equal(result.sent, 4);
  assert.deepEqual(await env.listed(), expected);
  await env.run();
  assert.equal(env.pushes.length, 4);
  assert.deepEqual(await env.listed(), expected);
  assert.deepEqual(env.supabase.failures, []);
});

test('falha no envio não impede a lista, e a nova tentativa não repete nela', async (t) => {
  const env = await setup(t);
  await env.device(phone);
  env.pushStatus = 500;
  assert.equal((await env.run()).sent, 0);
  assert.deepEqual(await env.listed(), expected);
  assert.equal(await env.logged(), 0);
  await env.sql('update public.notices set read_at = now()');
  env.pushStatus = 201;
  assert.equal((await env.run()).sent, 2);
  assert.deepEqual(await env.listed(), expected);
  assert.equal((await env.sql('select count(*)::int as n from public.notices where read_at is null'))[0].n, 0, 'o lido continua lido');
});

test('falha ao guardar não impede o envio, e o aviso entra na lista na vez seguinte', async (t) => {
  const env = await setup(t);
  await env.device(phone);
  env.broken = (url, method) => method === 'POST' && url.pathname.endsWith('/notices');
  assert.equal((await env.run()).sent, 2);
  assert.ok(await env.logged() >= 2);
  assert.deepEqual(await env.listed(), []);
  env.broken = () => false;
  assert.equal((await env.run()).sent, 0, 'o celular não recebe de novo');
  assert.deepEqual(await env.listed(), expected);
});

test('aviso desligado não entra na lista; ligado em um dos aparelhos, entra', async (t) => {
  const env = await setup(t);
  await env.device(phone, { billDue: false });
  await env.run();
  assert.deepEqual(await env.listed(), [expected[1]]);
  await env.device(laptop, { billDue: true, budget: false });
  await env.run();
  assert.deepEqual(await env.listed(), expected);
});

test('sem aparelho vale a última escolha guardada', async (t) => {
  const env = await setup(t);
  await env.device(phone, { budget: false });
  await env.sql('delete from public.push_subscriptions');
  await env.run();
  assert.deepEqual(await env.listed(), [expected[0]]);
});

test('o webhook lista só os gastos altos da conta pedida', async (t) => {
  const env = await setup(t);
  await env.sql(`insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status,source,external_id,created_at)
    values ($1,$2,'2026-12-30','TV ficticia',-250000,'expense','Casa','confirmed','pluggy','tv','2026-12-30T14:00:00Z')`, [owner, env.account]);
  await env.run({ userId: owner, kinds: ['large_expense'] });
  assert.deepEqual((await env.listed()).map((line) => line.replace(/\s/g, ' ')), ['large_expense: Gasto de R$ 2.500,00']);
  assert.equal(env.requests.length, 4, env.requests.join('\n'));
});

test('sem a migration os avisos vão para o celular como antes', async (t) => {
  const env = await setup(t, { until: '20261230110000' });
  await env.device(phone);
  t.mock.method(console, 'error', () => {});
  assert.equal((await env.run()).sent, 2);
  await env.sql('delete from public.push_subscriptions');
  assert.equal((await env.run()).idle, true);
});

test('os oito tipos entram no banco com texto que continua certo dias depois, mesmo com nome enorme', async (t) => {
  const env = await setup(t);
  const long = '🧾'.repeat(400);
  const items = [
    { kind: 'bill_due', ref: 'a', label: long, amount: 100, date: '2026-12-31' },
    { kind: 'invoice_closing', ref: 'b', label: 'Cartão', amount: 500, date: '2027-01-01' },
    { kind: 'large_expense', ref: 'c', label: long, amount: 90000, date: '2026-12-30' },
    { kind: 'budget', ref: 'd', label: 'Casa', amount: 90, limit: 100, level: 80 },
    { kind: 'monthly_summary', ref: 'e', label: 'novembro', amount: 0 },
    { kind: 'subscription', ref: 'nova:f', label: long, amount: 3990 },
    { kind: 'investment_maturity', ref: 'g', label: 'Investimento', amount: 0, date: '2027-01-02' },
    { kind: 'bank_stopped', ref: 'acesso:h', label: 'Banco Exemplo', amount: 0 },
  ];
  const listed = listedNotices(items);
  const { error } = await env.db.from('notices').upsert(listed.map((row) => ({ user_id: owner, ...row })), { ignoreDuplicates: true });
  assert.equal(error, null);
  assert.equal((await env.listed()).length, 8);
  assert.doesNotMatch(listed.map(({ title, body }) => `${title} ${body}`).join(' '), /amanhã|em 2 dias/);
});

test('a limpeza do registro de envio não apaga nenhuma linha de diagnóstico', async (t) => {
  const env = await setup(t);
  await env.sql(`insert into public.notification_log(user_id,kind,ref,sent_at) values
    ($1,'diag_invest','000','2026-01-01'), ($1,'diag_faturas','001','2026-01-01'), ($1,'bill_due','velha','2026-01-01'), ($1,'bill_due','nova','2026-12-29')`, [owner]);
  await pruneLog(env.db, noon);
  assert.deepEqual((await env.sql('select ref from public.notification_log order by ref')).map((row) => row.ref), ['000', '001', 'nova']);
});
