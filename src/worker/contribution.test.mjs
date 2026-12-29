// "Dia de aporte": o aviso mensal no cron. Banco em memória com as migrations reais (supabase/mockRest.mjs),
// serviço de push de mentira. Dados fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';
import { supabaseContribution } from '../backend/contribution.ts';
import { composeNotices, contributionDate, contributionItem } from '../notices.ts';
import { runNotices, SubrequestBudget } from './notifications.ts';
import { toBase64Url } from './webpush.ts';

const other = '00000000-0000-4000-8000-000000000002';
/** A time of day in São Paulo. */
const at = (date, time) => new Date(`${date}T${time}:00-03:00`);

const vapid = await (async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), privateKey: d, subject: 'https://app.example' };
})();

async function setup(t, options) {
  const supabase = await mockSupabase(options);
  const realFetch = globalThis.fetch;
  const env = { supabase, sql: supabase.query, pushes: [] };
  globalThis.fetch = async (url) => {
    env.pushes.push(String(url));
    return new Response(null, { status: 201 });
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
        return supabase.fetch(new URL(request.url), request.method, request.headers, await request.text());
      },
    },
  });
  env.device = async (user = owner, endpoint = 'https://fcm.googleapis.com/fcm/send/celular') => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    await env.sql('insert into public.push_subscriptions(user_id,endpoint,p256dh,auth) values ($1,$2,$3,$4)',
      [user, endpoint, toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), toBase64Url(new Uint8Array(16).fill(7))]);
  };
  env.remind = ({ user = owner, enabled = true, day = null, note = '', since = '2026-01-01' } = {}) => env.sql(
    'insert into public.contribution_reminders(user_id,enabled,day_of_month,note,since) values ($1,$2,$3,$4,$5)', [user, enabled, day, note, since]);
  /** One cron pass, with the list filled afterwards when nobody is subscribed (as index.ts does). */
  env.run = async (now) => {
    const result = await runNotices(env.db, new SubrequestBudget(45), vapid, { now });
    await result.list?.();
    return result;
  };
  env.listed = () => env.sql("select ref, title, body, url from public.notices where kind='contribution_day' order by ref");
  return env;
}

test('primeira segunda-feira do mês, também quando o mês começa nela ou no domingo', () => {
  assert.equal(contributionDate('2027-01', null), '2027-01-04'); // começa numa sexta
  assert.equal(contributionDate('2027-02', null), '2027-02-01'); // começa na segunda
  assert.equal(contributionDate('2027-03', null), '2027-03-01'); // começa na segunda
  assert.equal(contributionDate('2026-11', null), '2026-11-02'); // começa no domingo
  assert.equal(contributionDate('2026-12', null), '2026-12-07'); // começa na terça
});

test('dia fixo em mês curto vale o último dia', () => {
  assert.equal(contributionDate('2027-02', 31), '2027-02-28');
  assert.equal(contributionDate('2028-02', 30), '2028-02-29');
  assert.equal(contributionDate('2027-04', 31), '2027-04-30');
  assert.equal(contributionDate('2027-04', 5), '2027-04-05');
});

test('só no dia, com dois dias de folga, e nunca uma data de antes da escolha', () => {
  const rule = { day: null, note: '', since: '2026-01-01' };
  const ref = (today, more) => contributionItem(today, { ...rule, ...more })?.ref;
  assert.equal(ref('2027-01-03'), undefined);
  assert.equal(ref('2027-01-04'), '2027-01');
  assert.equal(ref('2027-01-06'), '2027-01');
  assert.equal(ref('2027-01-07'), undefined);
  assert.equal(ref('2027-01-05', { since: '2027-01-05' }), undefined);
  assert.equal(ref('2027-01-04', { since: '2027-01-04' }), '2027-01');
  // Dia 31 perdido ainda sai no dia 1, contado no mês dele.
  assert.equal(ref('2027-02-01', { day: 31 }), '2027-01');
});

test('o texto da notificação é neutro: sem valor e sem o plano da pessoa', () => {
  const item = contributionItem('2027-01-04', { day: null, note: 'R$ 500 em reserva', since: '2026-01-01' });
  const [notice] = composeNotices([item]);
  assert.equal(notice.title, 'Dia de aporte');
  assert.equal(notice.url, '/?abrir=investments');
  assert.doesNotMatch(`${notice.title} ${notice.body}`, /R\$|\d|reserva/);
});

test('sai às 9h de São Paulo, uma vez no mês, mesmo com o cron repetido ou atrasado', async (t) => {
  const env = await setup(t);
  await env.device();
  await env.remind({ note: 'Reserva primeiro' });
  await env.run(at('2027-01-03', '23:00')); // já é dia 4 em UTC
  await env.run(at('2027-01-04', '08:00'));
  assert.equal(env.pushes.length, 0);
  assert.equal((await env.run(at('2027-01-04', '09:00'))).sent, 1);
  await env.run(at('2027-01-04', '09:00'));
  await env.run(at('2027-01-04', '11:00'));
  await env.run(at('2027-01-05', '09:00'));
  assert.equal(env.pushes.length, 1);
  assert.deepEqual(await env.listed(), [{ ref: '2027-01', title: 'Dia de aporte', body: 'Seu plano: Reserva primeiro', url: '/?abrir=investments' }]);
  // O mês seguinte avisa de novo; aqui o cron das 9h não rodou.
  assert.equal((await env.run(at('2027-02-01', '15:00'))).sent, 1);
  assert.equal(env.pushes.length, 2);
  assert.deepEqual(env.supabase.failures, []);
});

test('trocar o dia depois de avisado não repete o aviso no mesmo mês', async (t) => {
  const env = await setup(t);
  await env.device();
  await env.remind();
  await env.run(at('2027-01-04', '09:00'));
  await env.sql("update public.contribution_reminders set day_of_month=20");
  await env.sql("update public.contribution_reminders set since='2027-01-05'");
  await env.run(at('2027-01-20', '09:00'));
  assert.equal(env.pushes.length, 1);
});

test('desligado não avisa nem entra na lista, e cada conta só recebe o seu', async (t) => {
  const env = await setup(t);
  await env.sql('insert into auth.users(id) values ($1)', [other]);
  await env.device();
  await env.device(other, 'https://web.push.apple.com/outra');
  await env.remind({ enabled: false });
  await env.run(at('2027-01-04', '09:00'));
  assert.equal(env.pushes.length, 0);
  await env.remind({ user: other });
  await env.run(at('2027-01-04', '11:00'));
  assert.deepEqual(env.pushes, ['https://web.push.apple.com/outra']);
  assert.deepEqual((await env.sql("select user_id from public.notices where kind='contribution_day'")).map(({ user_id }) => user_id), [other]);
});

test('sem aparelho o aviso só entra na lista do sininho', async (t) => {
  const env = await setup(t);
  await env.remind();
  const result = await env.run(at('2027-01-04', '09:00'));
  assert.equal(result.idle, true);
  await env.run(at('2027-01-04', '11:00'));
  assert.equal(env.pushes.length, 0);
  const [notice, ...rest] = await env.listed();
  assert.equal(rest.length, 0);
  assert.equal(notice.title, 'Dia de aporte');
});

test('o app lê e grava a própria escolha; a data de começo só muda quando a regra muda', async (t) => {
  const env = await setup(t);
  const app = supabaseContribution(env.db);
  await env.sql(`select set_config('request.jwt.claim.sub', '${owner}', false)`);
  assert.deepEqual(await app.load(), { enabled: false, day: null, note: '' });
  await app.save({ enabled: true, day: null, note: '  Reserva primeiro ' });
  assert.deepEqual(await app.load(), { enabled: true, day: null, note: 'Reserva primeiro' });
  const since = async () => (await env.sql("select since::text from public.contribution_reminders where user_id=$1", [owner]))[0].since;
  const old = () => env.sql("update public.contribution_reminders set since='2000-01-01'");
  await old();
  await app.save({ enabled: true, day: null, note: 'Outro plano' });
  assert.equal(await since(), '2000-01-01');
  await app.save({ enabled: true, day: 10, note: '' });
  assert.notEqual(await since(), '2000-01-01');
  await app.save({ enabled: false, day: 10, note: '' });
  await old();
  await app.save({ enabled: true, day: 10, note: '' });
  assert.notEqual(await since(), '2000-01-01');
  assert.deepEqual(env.supabase.failures, []);
});

test('sem a migration a opção não aparece e o cron segue', async (t) => {
  const env = await setup(t, { until: '20261230120000' });
  assert.equal(await supabaseContribution(env.db).load(), null);
  await env.device();
  const [account] = await env.sql("insert into public.accounts(user_id,name) values ($1,'Banco') returning id", [owner]);
  await env.sql(`insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status)
    values ($1,$2,'2027-01-05','Energia',-16340,'expense','Casa','planned')`, [owner, account.id]);
  const realError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args[0]);
  t.after(() => { console.error = realError; });
  assert.equal((await env.run(at('2027-01-04', '09:00'))).sent, 1);
  assert.ok(errors.includes('contribution notices'));
});
