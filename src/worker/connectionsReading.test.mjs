// A leitura única das conexões, pelo agendamento do Worker de verdade, contra um Supabase e uma Pluggy de mentira. Dados fictícios.
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';

// O Worker importa como o Vite resolve: sem extensão, e figuras e o manifesto como texto.
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[a-z]+(\\?.*)?$/i.test(specifier)) return next(specifier + '.ts', context);
    return next(specifier, context);
  }
  export async function load(url, context, next) {
    if (/\\.(svg|png|webp|webmanifest)(\\?.*)?$/.test(url)) return { format: 'module', source: 'export default "{}"', shortCircuit: true };
    return next(url, context);
  }`));
const worker = (await import('./index.ts')).default;
const { seal } = await import('./credentials.ts');

const ids = [1, 2, 3].map((n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`);
const key = 'ab'.repeat(32);
const evenHour = '2026-12-29T15:00:00Z'; // 12h em São Paulo: hora de sincronizar
const secrets = ['ATIVO SECRETO', 'BANCO SECRETO', 'Fulano', 'consent-secreto', 'recurso-secreto', 'posicao-secreta', '4321', '98765', 'mensagem secreta',
  'corpo secreto', 'chave-secreta', 'segredo-ficticio', 'dono@example.test', ...ids];

const answers = {
  item: (id) => ({
    id, status: 'UPDATED', executionStatus: 'PARTIAL_SUCCESS', connector: { id: 200, name: 'BANCO SECRETO' }, products: ['TRANSACTIONS', 'ACCOUNTS', 'Conta do Fulano'],
    lastUpdatedAt: '2026-12-29T10:20:30.000Z', consentExpiresAt: null, resourcesCollectedAt: '2026-12-29T10:21:00.000Z', hasResourcesPendingAuthorization: false,
    error: { code: 'SITE_NOT_AVAILABLE', message: 'mensagem secreta' },
    statusDetail: { investments: { isUpdated: false, lastUpdatedAt: '2026-12-23T01:02:03.000Z',
      warnings: [{ code: 'INV_001', message: 'mensagem secreta', providerMessage: 'mensagem secreta' }, { code: '004' }] } },
  }),
  resources: () => ({ total: 3, results: [{ resourceId: 'recurso-secreto', type: 'ACCOUNT', status: 'AVAILABLE' },
    { resourceId: 'recurso-secreto', type: 'VARIABLE_INCOME', status: 'UNAVAILABLE' }, { resourceId: 'recurso-secreto', type: 'VARIABLE_INCOME', status: 'UNAVAILABLE' }] }),
  consents: () => ({ total: 1, results: [{ id: 'consent-secreto', itemId: ids[0], products: ['ACCOUNTS'], openFinancePermissionsGranted: ['INVESTMENTS_ALL', 'ACCOUNTS_ALL'],
    createdAt: '2026-12-23T04:26:00.000Z', expiresAt: null, revokedAt: null }] }),
  investments: () => ({ totalPages: 1, results: [{ id: 'posicao-secreta', name: 'ATIVO SECRETO', status: 'TOTAL_WITHDRAWAL', balance: 0 },
    { id: 'posicao-secreta-2', name: 'ATIVO SECRETO', status: 'ACTIVE', balance: 4321.09, amount: 98765 }] }),
};
const partOf = ({ pathname }) => (pathname === '/investments' ? 'investments' : pathname === '/consents' ? 'consents'
  : pathname.endsWith('/resources') ? 'resources' : /^\/items\/[^/]+$/.test(pathname) ? 'item' : null);

/** `pluggy(part, itemId)`: um código HTTP, um erro de rede ou nada (a resposta normal). */
async function setup(t, { pluggy = () => undefined, admin, refuseLog = false } = {}) {
  const supabase = await mockSupabase();
  await supabase.db.query('insert into public.pluggy_credentials(user_id,client_id,client_secret,webhook_token_hash) values ($1,$2,$3,$4)',
    [owner, '55555555-5555-4555-8555-555555555555', await seal('segredo-ficticio-123', key, owner), 'x']);
  for (const [index, id] of ids.entries()) {
    await supabase.db.query("insert into public.pluggy_items(user_id,item_id,connector_name,own_app,created_at,investments_status) values ($1,$2,'BANCO SECRETO',true,$3,'reconnect')",
      [owner, id, `2026-12-0${index + 1}`]);
  }
  await supabase.db.query(`insert into public.investments(user_id,name,institution,value_cents,as_of,source,external_id,pluggy_item_id)
    values ($1,'ATIVO SECRETO','BANCO SECRETO',432109,'2026-12-22','pluggy','posicao-secreta',$2)`, [owner, ids[0]]);
  const calls = [], logged = [];
  const real = { fetch: globalThis.fetch, error: console.error };
  console.error = (...args) => logged.push(args.map(String).join(' '));
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    calls.push(`${request.method} ${url.hostname === 'api.pluggy.ai' ? 'pluggy' : 'outro'} ${url.pathname}`);
    if (url.hostname === 'supabase.ficticio') {
      if (url.pathname === '/auth/v1/admin/users') return Response.json({ users: [{ id: owner, email: 'dono@example.test' }], aud: '' });
      if (refuseLog && request.method === 'POST' && url.pathname.endsWith('/notification_log')) return Response.json({ code: '42501', message: 'recusado' }, { status: 403 });
      return supabase.fetch(url, request.method, request.headers, await request.text());
    }
    if (url.hostname !== 'api.pluggy.ai') return new Response('{}', { status: 503 });
    if (url.pathname === '/auth') return Response.json({ apiKey: 'chave-secreta' });
    const part = partOf(url);
    if (!part) return Response.json({ results: [], next: null, totalPages: 1 });
    const id = url.searchParams.get('itemId') ?? url.pathname.split('/')[2];
    const other = pluggy(part, id);
    if (other instanceof Error) throw other;
    return other ? new Response('corpo secreto', { status: other }) : Response.json(answers[part](id));
  };
  t.after(() => { globalThis.fetch = real.fetch; console.error = real.error; return supabase.db.close(); });
  const env = { SUPABASE_URL: 'http://supabase.ficticio', SUPABASE_SERVICE_ROLE_KEY: 'service-ficticia', PLUGGY_CREDENTIALS_KEY: key, ADMIN_EMAILS: admin };
  const cron = async () => {
    calls.length = 0;
    const pending = [];
    await worker.scheduled({ scheduledTime: Date.parse(evenHour) }, env, { waitUntil: (promise) => pending.push(promise) });
    await Promise.all(pending);
    return [...calls];
  };
  const state = async () => JSON.stringify([await supabase.query('select * from public.pluggy_items order by created_at'), await supabase.query('select * from public.investments')]);
  const rows = () => supabase.query('select kind, ref from public.notification_log order by ref');
  const text = async () => (await rows()).map((row) => row.ref.slice(4)).join('');
  return { cron, state, rows, text, logged };
}
const admin = 'dono@example.test';
const synced = (calls) => calls.some((call) => call.startsWith('PATCH outro /rest/v1/pluggy_items'));
const readings = (calls) => calls.filter((call) => call.endsWith('/consents') || call.endsWith('/resources'));

test('lê cada conexão uma única vez, só com GET, sem mudar nada no app, e guarda só estados, nomes de produto, datas e contagens', async (t) => {
  const env = await setup(t, { admin });
  const before = await env.state();
  const first = await env.cron();
  t.diagnostic(`leitura das três conexões: ${first.length} chamadas`);
  const asked = first.filter((call) => call.includes(' pluggy '));
  assert.deepEqual(asked.filter((call) => !call.startsWith('GET ')), ['POST pluggy /auth'], 'só o login não é GET');
  assert.equal(asked.length, 13, asked.join('\n'));
  for (const id of ids) assert.equal(asked.filter((call) => call.includes(`/items/${id}`)).length, 2);
  assert.deepEqual(first.filter((call) => call.includes(' outro ') && !/^(GET|HEAD) /.test(call)), Array(4).fill('POST outro /rest/v1/notification_log'), 'só o registro é gravado');
  assert.equal(await env.state(), before);

  const saved = await env.rows();
  assert.ok(saved.every((row) => row.kind === 'diag_leitura' && row.ref.length <= 200));
  const text = await env.text();
  for (const secret of secrets) assert.ok(!text.includes(secret), `gravou ${secret}`);
  assert.ok(text.includes('conexao1 item http=200 status=UPDATED execucao=PARTIAL_SUCCESS erro=SITE_NOT_AVAILABLE espelho=sim atualizou=2026-12-29T10:20 permissaoAte=- '
    + 'recursosLidos=2026-12-29T10:21 pendente=nao produtos=ACCOUNTS,OUTRO,TRANSACTIONS detalhe=investments:nao:2026-12-23T01:02:INV_001,004'), text);
  assert.ok(text.includes('conexao2 recursos http=200 total=3 ACCOUNT:AVAILABLE=1,VARIABLE_INCOME:UNAVAILABLE=2'), text);
  assert.ok(text.includes('conexao3 permissoes http=200 total=1 [criada=2026-12-23T04:26 vence=- revogada=- produtos=ACCOUNTS permitidos=ACCOUNTS_ALL,INVESTMENTS_ALL]'), text);
  assert.ok(text.includes('conexao3 investimentos http=200 total=2 comSaldo=1 ACTIVE=1,TOTAL_WITHDRAWAL=1'), text);
  assert.deepEqual(env.logged, []);

  // Na hora seguinte, o trabalho normal; a leitura não se repete.
  const next = await env.cron();
  assert.ok(synced(next), next.join('\n'));
  assert.deepEqual(readings(next), []);
  assert.equal((await env.rows()).length, saved.length);
});

test('uma chamada que falha fica registrada só com o código, e as outras conexões e a próxima sincronização seguem', async (t) => {
  const failures = { [`item ${ids[0]}`]: 500, [`investments ${ids[0]}`]: 403, [`resources ${ids[1]}`]: 404, [`consents ${ids[1]}`]: 503, [`item ${ids[1]}`]: new TypeError('mensagem secreta') };
  let failing = true;
  const env = await setup(t, { admin, pluggy: (part, id) => (failing ? failures[`${part} ${id}`] : undefined) });
  await env.cron();
  const text = await env.text();
  for (const secret of secrets) assert.ok(!text.includes(secret) && !env.logged.join('\n').includes(secret), `gravou ${secret}`);
  for (const line of ['conexao1 item falha=500', 'conexao1 investimentos falha=403', 'conexao2 item falha=TypeError', 'conexao2 recursos falha=404', 'conexao2 permissoes falha=503',
    'conexao1 recursos http=200', 'conexao2 investimentos http=200', 'conexao3 item http=200', 'conexao3 investimentos http=200']) assert.ok(text.includes(line), `${line}\n${text}`);
  failing = false;
  assert.ok(synced(await env.cron()));
});

test('pior caso: tudo recusado com 401 e tentado de novo ainda cabe em 50 chamadas e é registrado inteiro', async (t) => {
  const env = await setup(t, { admin, pluggy: () => 401 });
  const calls = await env.cron();
  t.diagnostic(`pior caso da leitura: ${calls.length} chamadas`);
  assert.ok(calls.length <= 50, String(calls.length));
  const text = await env.text();
  assert.equal(text.match(/falha=401/g)?.length, 12, text);
});

for (const [name, options] of [['sem conseguir marcar o início', { admin, refuseLog: true }], ['sem administrador configurado', {}], ['com administrador sem conta', { admin: 'outra@example.test' }]]) {
  test(`${name}, nada é lido e o agendamento segue normal`, async (t) => {
    const env = await setup(t, options);
    const calls = await env.cron();
    assert.deepEqual(readings(calls), []);
    assert.ok(synced(calls), calls.join('\n'));
    assert.equal((await env.rows()).length, 0);
  });
}
