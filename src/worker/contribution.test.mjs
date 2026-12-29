// "Dia de aporte": o aviso mensal no cron, sem nada para a pessoa cadastrar. Banco em memória com as migrations
// reais (supabase/mockRest.mjs), serviço de push de mentira. Dados fictícios.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';
import { composeNotices, contributionItem, firstMonday, normalizePreferences } from '../notices.ts';
import { runNotices, SubrequestBudget } from './notifications.ts';
import { toBase64Url } from './webpush.ts';

const other = '00000000-0000-4000-8000-000000000002';
/** A time of day in São Paulo. */
const at = (date, time) => new Date(`${date}T${time}:00-03:00`);
const body = 'Chegou o dia do aporte deste mês. Toque para abrir Investimentos.';

const vapid = await (async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), privateKey: d, subject: 'https://app.example' };
})();

async function setup(t) {
  const supabase = await mockSupabase();
  const realFetch = globalThis.fetch;
  const env = { supabase, sql: supabase.query, pushes: [], pushStatus: 201, requests: [] };
  globalThis.fetch = async (url) => {
    if (env.pushStatus === 201) env.pushes.push(String(url));
    return new Response(null, { status: env.pushStatus });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    return supabase.db.close();
  });
  env.db = createClient('http://supabase.ficticio', 'service-ficticia', {
    auth: { persistSession: false, autoRefreshToken: false }, db: { retry: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        env.requests.push(new URL(request.url).pathname);
        return supabase.fetch(new URL(request.url), request.method, request.headers, await request.text());
      },
    },
  });
  /** Without `preferences`, a device that subscribed before this notice existed. */
  env.device = async (user = owner, endpoint = 'https://fcm.googleapis.com/fcm/send/celular', preferences = { billDue: true }) => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    await env.sql('insert into public.push_subscriptions(user_id,endpoint,p256dh,auth,preferences) values ($1,$2,$3,$4,$5)',
      [user, endpoint, toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
        toBase64Url(new Uint8Array(16).fill(7)), JSON.stringify(preferences)]);
  };
  env.invest = ({ user = owner, value = 100_000, closed = false } = {}) => env.sql(
    "insert into public.investments(user_id,name,value_cents,as_of,closed) values ($1,'CDB ficticio',$2,'2026-12-01',$3)", [user, value, closed]);
  /** One cron pass, with the list filled afterwards when nobody is subscribed (as index.ts does). */
  env.run = async (now) => {
    const result = await runNotices(env.db, new SubrequestBudget(45), vapid, { now });
    await result.list?.();
    return result;
  };
  env.listed = () => env.sql("select user_id, ref, title, body, url from public.notices where kind='contribution_day' order by user_id, ref");
  return env;
}

test('primeira segunda-feira do mês, também quando o mês começa nela ou no domingo', () => {
  assert.equal(firstMonday('2027-01'), '2027-01-04'); // começa numa sexta
  assert.equal(firstMonday('2027-02'), '2027-02-01'); // começa na segunda
  assert.equal(firstMonday('2026-11'), '2026-11-02'); // começa no domingo
  assert.equal(firstMonday('2026-12'), '2026-12-07'); // começa na terça
});

test('só na primeira segunda e nos dois dias seguintes', () => {
  const ref = (today) => contributionItem(today)?.ref;
  assert.equal(ref('2027-01-03'), undefined);
  assert.equal(ref('2027-01-04'), '2027-01');
  assert.equal(ref('2027-01-06'), '2027-01');
  assert.equal(ref('2027-01-07'), undefined);
  assert.equal(ref('2027-01-29'), undefined);
  assert.equal(ref('2027-02-01'), '2027-02');
});

test('texto fixo, sem valor, abrindo Investimentos; a chave vem ligada', () => {
  const [notice] = composeNotices([contributionItem('2027-01-04')]);
  assert.deepEqual([notice.title, notice.body, notice.url], ['Dia de aporte', body, '/?abrir=investments']);
  assert.equal(normalizePreferences({}).contributionDay, true);
  assert.equal(normalizePreferences({ billDue: false }).contributionDay, true);
  assert.equal(normalizePreferences({ contributionDay: false }).contributionDay, false);
});

test('vencimento de investimento também vem ligado; quem gravou desligado continua desligado', () => {
  assert.equal(normalizePreferences({ billDue: true }).investmentMaturity, true);
  assert.equal(normalizePreferences({ investmentMaturity: false }).investmentMaturity, false);
});

test('conta com investimento e nenhuma preferência gravada recebe, às 9h, uma vez no mês', async (t) => {
  const env = await setup(t);
  await env.device();
  await env.invest();
  await env.invest();
  await env.run(at('2027-01-03', '23:00')); // já é dia 4 em UTC
  await env.run(at('2027-01-04', '08:00'));
  assert.equal(env.pushes.length, 0);
  assert.equal((await env.run(at('2027-01-04', '09:00'))).sent, 1);
  await env.run(at('2027-01-04', '09:00'));
  await env.run(at('2027-01-04', '11:00'));
  await env.run(at('2027-01-05', '09:00'));
  await env.run(at('2027-01-06', '21:00'));
  assert.equal(env.pushes.length, 1);
  assert.deepEqual(await env.listed(), [{ user_id: owner, ref: '2027-01', title: 'Dia de aporte', body, url: '/?abrir=investments' }]);
  // O mês seguinte avisa de novo; aqui o cron das 9h não rodou.
  assert.equal((await env.run(at('2027-02-01', '15:00'))).sent, 1);
  assert.equal(env.pushes.length, 2);
  assert.deepEqual(env.supabase.failures, []);
});

test('sem investimento em aberto não avisa nem entra na lista, e cada conta só recebe o seu', async (t) => {
  const env = await setup(t);
  await env.sql('insert into auth.users(id) values ($1)', [other]);
  await env.device();
  await env.device(other, 'https://web.push.apple.com/outra');
  await env.invest({ closed: true });
  await env.invest({ value: 0 });
  await env.run(at('2027-01-04', '09:00'));
  assert.equal(env.pushes.length, 0);
  assert.deepEqual(await env.listed(), []);
  await env.invest({ user: other });
  await env.run(at('2027-01-04', '11:00'));
  assert.deepEqual(env.pushes, ['https://web.push.apple.com/outra']);
  assert.deepEqual((await env.listed()).map(({ user_id }) => user_id), [other]);
  assert.deepEqual(env.supabase.failures, []);
});

test('chave desligada no aparelho não recebe; o outro aparelho da mesma conta recebe', async (t) => {
  const env = await setup(t);
  await env.device(owner, 'https://fcm.googleapis.com/fcm/send/desligado', { contributionDay: false });
  await env.invest();
  await env.run(at('2027-01-04', '09:00'));
  assert.equal(env.pushes.length, 0);
  await env.device(owner, 'https://web.push.apple.com/ligado');
  await env.run(at('2027-01-04', '11:00'));
  assert.deepEqual(env.pushes, ['https://web.push.apple.com/ligado']);
});

test('push que falha é tentado de novo nos dois dias seguintes', async (t) => {
  const env = await setup(t);
  await env.device();
  await env.invest();
  t.mock.method(console, 'error', () => {});
  env.pushStatus = 500;
  await env.run(at('2027-01-04', '09:00'));
  await env.run(at('2027-01-05', '09:00'));
  env.pushStatus = 201;
  assert.equal((await env.run(at('2027-01-06', '09:00'))).sent, 1);
  assert.equal((await env.run(at('2027-01-06', '11:00'))).sent, 0);
});

test('depois da janela nada sai atrasado, nem na estreia; dentro dela sai', async (t) => {
  const env = await setup(t);
  await env.device();
  await env.invest();
  // Primeira execução já publicada, depois da janela de janeiro.
  await env.run(at('2027-01-07', '09:00'));
  await env.run(at('2027-01-20', '09:00'));
  await env.run(at('2027-01-31', '09:00'));
  assert.equal(env.pushes.length, 0);
  assert.deepEqual(await env.listed(), []);
  // Fora da janela nem a carteira é consultada por causa deste aviso.
  env.requests.length = 0;
  await env.run(at('2027-01-20', '11:00'));
  const outside = env.requests.filter((path) => path.endsWith('/investments')).length;
  env.requests.length = 0;
  assert.equal((await env.run(at('2027-02-03', '21:00'))).sent, 1);
  assert.equal(env.requests.filter((path) => path.endsWith('/investments')).length, outside + 1);
});

test('sem aparelho o aviso só entra na lista do sininho', async (t) => {
  const env = await setup(t);
  await env.invest();
  const result = await env.run(at('2027-01-04', '09:00'));
  assert.equal(result.idle, true);
  await env.run(at('2027-01-04', '11:00'));
  assert.equal(env.pushes.length, 0);
  assert.equal((await env.listed()).length, 1);
});

test('a migration tira só o "desligado" gravado do vencimento, pode rodar de novo e a conta passa a receber', async (t) => {
  const env = await setup(t);
  const migration = await readFile(new URL('../../supabase/migrations/20261230130000_investment_maturity_default.sql', import.meta.url), 'utf8');
  await env.sql("insert into public.investments(user_id,name,value_cents,as_of,matures_on) values ($1,'CDB ficticio',100000,'2026-12-01','2027-01-18')", [owner]);
  const choices = { billDue: false, largeExpenseMin: 12300, budget: false, contributionDay: false };
  await env.device(owner, 'https://fcm.googleapis.com/fcm/send/desligado', { ...choices, investmentMaturity: false });
  const stored = async () => Object.fromEntries((await env.sql('select endpoint, preferences from public.push_subscriptions'))
    .map((row) => [row.endpoint.split('/').at(-1), row.preferences]));
  const falses = async () => Number((await env.sql(
    "select count(*) as n from public.push_subscriptions where preferences -> 'investmentMaturity' = 'false'::jsonb"))[0].n);

  // Antes: gravado como desligado, não vai nada.
  await env.run(at('2027-01-12', '09:00'));
  assert.equal(env.pushes.length, 0);

  await env.device(owner, 'https://web.push.apple.com/ligado', { investmentMaturity: true, billDue: true });
  await env.device(owner, 'https://web.push.apple.com/sem-escolha', { budget: false });
  assert.equal(await falses(), 1);
  await env.supabase.db.exec(migration);
  const after = await stored();
  assert.deepEqual(after, {
    desligado: choices,
    ligado: { investmentMaturity: true, billDue: true },
    'sem-escolha': { budget: false },
  });
  assert.equal(await falses(), 0);
  await env.supabase.db.exec(migration);
  assert.deepEqual(await stored(), after);

  await env.sql("delete from public.push_subscriptions where endpoint like '%apple.com%'");
  await env.run(at('2027-01-12', '11:00'));
  assert.deepEqual(env.pushes, ['https://fcm.googleapis.com/fcm/send/desligado']);
  assert.deepEqual(env.supabase.failures, []);
});
