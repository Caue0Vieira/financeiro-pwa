// Sininho no Worker: o que runNotices guarda na lista, com aparelho, sem aparelho e com falhas. Banco em
// memória com as migrations reais (supabase/mockRest.mjs), serviço de push de mentira. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';
import { pruneLog, runNotices, SubrequestBudget } from './notifications.ts';
import { toBase64Url } from './webpush.ts';
import { composeNotices, defaultPreferences, invoicesClosing, linkTarget, listChoices, listedNotices } from '../notices.ts';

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
  env.supabaseFetch = async (input, init) => {
    const request = new Request(input, init);
    env.requests.push(`${request.method} ${new URL(request.url).pathname}`);
    // O push passa pelo mesmo orçamento e não é do banco.
    if (!request.url.startsWith('http://supabase.ficticio')) return globalThis.fetch(input, init);
    return supabase.fetch(new URL(request.url), request.method, request.headers, await request.text());
  };
  env.clientWith = (fetcher) => createClient('http://supabase.ficticio', 'service-ficticia', {
    auth: { persistSession: false, autoRefreshToken: false }, db: { retry: false }, global: { fetch: fetcher },
  });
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

test('desligar um aviso tira só do celular: a lista guarda tudo', async (t) => {
  const env = await setup(t);
  await env.device(phone, { billDue: false, budget: false });
  assert.equal((await env.run()).sent, 0);
  assert.equal(env.pushes.length, 0);
  assert.deepEqual(await env.listed(), expected);
});

test('o vencimento de investimento entra na lista mesmo desligado, sem ir ao celular', async (t) => {
  const env = await setup(t);
  await env.sql("insert into public.investments(user_id,name,value_cents,as_of,matures_on) values ($1,'CDB ficticio',100000,'2026-12-01','2027-01-02')", [owner]);
  await env.device(phone, { maturityNotice: false });
  assert.equal((await env.run()).sent, 2, 'só a conta e o limite vão ao celular');
  assert.deepEqual(await env.listed(), [...expected, 'investment_maturity: Investimento perto do vencimento']);
});

test('o valor de gasto alto escolhido continua valendo na lista, mesmo sem aparelho', async (t) => {
  const env = await setup(t);
  await env.sql(`insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status,source,external_id,created_at)
    values ($1,$2,'2026-12-30','TV ficticia',-250000,'expense','Casa','confirmed','pluggy','tv','2026-12-30T14:00:00Z')`, [owner, env.account]);
  await env.device(phone, { largeExpense: false, largeExpenseMin: 300000 });
  await env.sql('delete from public.push_subscriptions');
  await env.run({ userId: owner, kinds: ['large_expense'] });
  assert.deepEqual(await env.listed(), []);
  await env.device(laptop, { largeExpense: false, largeExpenseMin: 100000 });
  await env.run({ userId: owner, kinds: ['large_expense'] });
  assert.equal((await env.listed()).length, 1);
});

test('a regra da lista fica num ponto só: tudo ligado, com o menor valor de gasto alto', () => {
  const off = { ...defaultPreferences, billDue: false, largeExpense: false, largeExpenseMin: 90000 };
  const [choice, ...rest] = listChoices([off, { ...off, largeExpenseMin: 20000 }], defaultPreferences);
  assert.equal(rest.length, 0);
  assert.equal(choice.largeExpenseMin, 20000);
  assert.ok(Object.values(choice).every(Boolean));
  assert.equal(listChoices([], off)[0].largeExpenseMin, 90000);
  assert.equal(listChoices([])[0].largeExpenseMin, defaultPreferences.largeExpenseMin);
});

const cardA = '00000000-0000-4000-8000-0000000000a1';
const cardB = '00000000-0000-4000-8000-0000000000b2';

test('a fatura fechando leva ao cartão e ao mês certos; com várias no mesmo push, a Contas a pagar', () => {
  // Fecha dia 1º, vence dia 10: em 30/12 é a fatura de janeiro. A outra fecha dia 1º e vence no mês seguinte.
  const items = invoicesClosing('2026-12-30', [
    { id: cardA, name: 'Cartão A', closingDay: 1, dueDay: 10 },
    { id: cardB, name: 'Cartão B', closingDay: 1, dueDay: 1 },
  ], []);
  assert.deepEqual(items.map((item) => item.bill), [{ cardId: cardA, month: '2027-01' }, { cardId: cardB, month: '2027-02' }]);
  assert.equal(composeNotices(items)[0].url, '/?abrir=commitments');
  assert.equal(composeNotices([items[0]])[0].url, `/?abrir=commitments&cartao=${cardA}&mes=2027-01`);
  assert.deepEqual(listedNotices(items).map((row) => row.url), [
    `/?abrir=commitments&cartao=${cardA}&mes=2027-01`, `/?abrir=commitments&cartao=${cardB}&mes=2027-02`,
  ]);
});

test('o link abre a fatura ou os resumos; o antigo e o de cartão que sumiu ficam na própria tela', () => {
  const cards = [{ id: cardA }, { id: cardB, archived: true }];
  assert.deepEqual(linkTarget(`/?abrir=commitments&cartao=${cardA}&mes=2027-01`, cards), { bill: { cardId: cardA, month: '2027-01' } });
  assert.deepEqual(linkTarget('/?abrir=analytics&aba=resumos', cards), { summaries: true });
  for (const href of [
    '/?abrir=commitments', '/?abrir=home', '/?abrir=analytics', '/', 'https://[',
    `/?abrir=commitments&cartao=${cardB}&mes=2027-01`,
    '/?abrir=commitments&cartao=00000000-0000-4000-8000-0000000000c3&mes=2027-01',
    `/?abrir=commitments&cartao=${cardA}&mes=2027-13`,
    `/?abrir=commitments&cartao=${cardA}`,
  ]) assert.equal(linkTarget(href, cards), undefined, href);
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
    { kind: 'invoice_closing', ref: 'b', label: 'Cartão', amount: 500, date: '2027-01-01', bill: { cardId: cardA, month: '2027-01' } },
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
  assert.equal((await env.listed()).length, 8, 'o banco aceita todos os destinos');
  assert.deepEqual((await env.sql("select url from public.notices where kind in ('invoice_closing','monthly_summary') order by kind")).map((row) => row.url),
    [`/?abrir=commitments&cartao=${cardA}&mes=2027-01`, '/?abrir=analytics&aba=resumos']);
  assert.doesNotMatch(listed.map(({ title, body }) => `${title} ${body}`).join(' '), /amanhã|em 2 dias/);
});

test('a limpeza do registro de envio não apaga nenhuma linha de diagnóstico', async (t) => {
  const env = await setup(t);
  await env.sql(`insert into public.notification_log(user_id,kind,ref,sent_at) values
    ($1,'diag_invest','000','2026-01-01'), ($1,'diag_faturas','001','2026-01-01'), ($1,'diag_leitura','002','2026-01-01'), ($1,'diag_cofrinho','003','2026-01-01'), ($1,'bill_due','velha','2026-01-01'), ($1,'bill_due','nova','2026-12-29')`, [owner]);
  await pruneLog(env.db, noon);
  assert.deepEqual((await env.sql('select ref from public.notification_log order by ref')).map((row) => row.ref), ['000', '001', '002', '003', 'nova']);
});

const purchase = (env, userId, account, key, cents, occurred, created = '2026-12-30T14:00:00Z') => env.sql(
  `insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status,source,external_id,created_at)
   values ($1,$2,$3,$4,$5,'expense','Casa','confirmed','pluggy',$4,$6)`, [userId, account, occurred, key, cents, created]);

test('conexão nova: compra antiga importada hoje não entra na lista como novidade', async (t) => {
  const env = await setup(t);
  await purchase(env, owner, env.account, 'antiga', -250000, '2026-03-10');
  await purchase(env, owner, env.account, 'atrasada', -250000, '2026-12-24');
  await env.run({ userId: owner, kinds: ['large_expense'] });
  assert.equal((await env.listed()).length, 1);
});

for (const room of [7, 8, 10]) {
  test(`webhook com ${room} chamadas livres: o push sai na hora`, async (t) => {
    const env = await setup(t);
    await env.device(phone);
    await purchase(env, owner, env.account, 'tv', -250000, '2026-12-30');
    const budget = new SubrequestBudget(room, env.supabaseFetch);
    const result = await runNotices(env.clientWith(budget.fetch), budget, vapid, { now: noon, userId: owner, kinds: ['large_expense'] });
    assert.equal(result.sent, 1, env.requests.join('\n'));
    assert.equal(await env.logged(), 1);
  });
}

test('no cron, o histórico de outra conta sem aparelho não tira o push de quem tem', async (t) => {
  const env = await setup(t);
  await env.device(phone);
  await purchase(env, owner, env.account, 'tv', -60000, '2026-12-30');
  const [account] = await env.sql("insert into public.accounts(user_id,name) values ($1,'Banco') returning id", [other]);
  for (let i = 0; i < 100; i++) await purchase(env, other, account.id, `velha${i}`, -900000 - i, '2026-04-01');
  await env.run();
  assert.equal((await env.sql("select count(*)::int as n from public.notification_log where kind='large_expense'"))[0].n, 1);
});
