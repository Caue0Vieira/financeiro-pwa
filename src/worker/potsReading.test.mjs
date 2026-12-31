// A leitura única sobre dinheiro em cofrinho, pelo agendamento do Worker de verdade, contra um Supabase e uma Pluggy
// de mentira. Dados fictícios.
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

const ids = [1, 2, 3, 4, 5, 6].map((n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`);
const key = 'ab'.repeat(32);
const at = (hour) => `2026-12-29T${String((hour + 3) % 24).padStart(2, '0')}:00:00Z`; // hora de Brasília
const secrets = ['SECRET', 'secreta', 'segredo-ficticio', 'dono@example.test', '1000', '1500', '4321', '98765', '7777', ...ids];

const reserved = (...amounts) => amounts.map((amount, i) => ({ name: `Caixinha SECRETA ${i}`, identification: `reserva-secreta-${i}`,
  availableAmounts: [{ amount, currencyCode: 'BRL', remuneration: { indexer: 'CDI', postFixedIndexerPercentage: 100 } }] }));
const account = (id, balance, bankData, extra = {}) => ({ id: `conta-secreta-${id}`, type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'Conta SECRETA',
  number: '7777-1', owner: 'PESSOA SECRETA', balance, bankData, ...extra });
const accounts = {
  [ids[0]]: [
    account('a', 1000, { closingBalance: 1500, automaticallyInvestedBalance: 500, hasReservedBalance: true, reservedBalances: reserved(300, 0) }),
    { id: 'cartao-secreto', type: 'CREDIT', name: 'Cartão SECRETO', balance: 98765 },
  ],
  [ids[1]]: [account('b', 4321.09, { closingBalance: 4321.09, automaticallyInvestedBalance: 4321.09, hasReservedBalance: false })],
  [ids[2]]: [
    account('c', 10, null, { subtype: 'SAVINGS_ACCOUNT' }),
    account('d', 200, { closingBalance: 500, automaticallyInvestedBalance: 98765, hasReservedBalance: true, reservedBalances: reserved(300) }),
    account('e', 50, { automaticallyInvestedBalance: 0, hasReservedBalance: true, transferNumber: '7777/SECRET' }, { subtype: 'Conta do SECRET' }),
  ],
};

/** `pluggy(itemId)`: um código HTTP, um erro de rede ou nada (a resposta normal). */
async function setup(t, { pluggy = () => undefined, admin = 'dono@example.test', connections = 3, refuse = () => false } = {}) {
  const supabase = await mockSupabase();
  await supabase.db.query('insert into public.pluggy_credentials(user_id,client_id,client_secret,webhook_token_hash) values ($1,$2,$3,$4)',
    [owner, '55555555-5555-4555-8555-555555555555', await seal('segredo-ficticio-123', key, owner), 'x']);
  for (const [index, id] of ids.slice(0, connections).entries()) {
    await supabase.db.query("insert into public.pluggy_items(user_id,item_id,connector_name,own_app,created_at) values ($1,$2,'BANCO SECRETO',true,$3)",
      [owner, id, `2026-12-0${index + 1}`]);
  }
  const [{ id: bank }] = await supabase.query("insert into public.accounts(user_id,name) values ($1,'Conta SECRETA') returning id", [owner]);
  await supabase.db.query('insert into public.pluggy_accounts(user_id,item_id,pluggy_account_id,account_id,balance_cents) values ($1,$2,$3,$4,100000)',
    [owner, ids[0], 'conta-secreta-a', bank]);
  const calls = [], logged = [];
  const real = { fetch: globalThis.fetch, error: console.error };
  console.error = (...args) => logged.push(args.map(String).join(' '));
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    calls.push(`${request.method} ${url.hostname === 'api.pluggy.ai' ? 'pluggy' : 'outro'} ${url.pathname}${url.search}`);
    if (url.hostname === 'supabase.ficticio') {
      if (url.pathname === '/auth/v1/admin/users') return Response.json({ users: [{ id: owner, email: 'dono@example.test' }], aud: '' });
      if (url.pathname.endsWith('/notification_log') && refuse(request)) return Response.json({ code: '42501', message: 'recusado' }, { status: 403 });
      return supabase.fetch(url, request.method, request.headers, await request.text());
    }
    if (url.hostname !== 'api.pluggy.ai') return new Response('{}', { status: 503 });
    if (url.pathname === '/auth') return Response.json({ apiKey: 'chave-secreta' });
    if (url.pathname !== '/accounts') return Response.json({ results: [], next: null, totalPages: 1 });
    const other = pluggy(url.searchParams.get('itemId'));
    if (other instanceof Error) throw other;
    return other ? new Response('corpo SECRETO', { status: other }) : Response.json({ results: accounts[url.searchParams.get('itemId')] ?? [] });
  };
  t.after(() => { globalThis.fetch = real.fetch; console.error = real.error; return supabase.db.close(); });
  const env = { SUPABASE_URL: 'http://supabase.ficticio', SUPABASE_SERVICE_ROLE_KEY: 'service-ficticia', PLUGGY_CREDENTIALS_KEY: key, ADMIN_EMAILS: admin ?? undefined };
  const cron = async (hour) => {
    calls.length = 0;
    const pending = [];
    await worker.scheduled({ scheduledTime: Date.parse(at(hour)) }, env, { waitUntil: (promise) => pending.push(promise) });
    await Promise.all(pending);
    return [...calls];
  };
  const state = async () => JSON.stringify(await Promise.all(['pluggy_items', 'pluggy_accounts', 'accounts', 'cards', 'investments', 'transactions', 'net_worth_snapshots']
    .map((table) => supabase.query(`select * from public.${table} order by 1`))));
  const rows = () => supabase.query('select kind, ref from public.notification_log order by ref');
  const text = async () => (await rows()).map((row) => row.ref.slice(4)).join('');
  return { cron, state, rows, text, logged };
}
const asked = (calls) => calls.filter((call) => call.includes(' pluggy '));
/** A sincronização normal pergunta as contas de uma conexão por vez; a leitura, de todas. */
const accountsAsked = (calls) => asked(calls).filter((call) => call.includes('pluggy /accounts')).length;
const writes = (calls) => calls.filter((call) => call.includes(' outro ') && !/^(GET|HEAD) /.test(call));

test('lê só as contas de cada conexão, uma vez, sem mudar nada no app, e guarda apenas sim ou não e contagens', async (t) => {
  const env = await setup(t);
  const before = await env.state();
  const first = await env.cron(11);
  assert.deepEqual(asked(first), ['POST pluggy /auth', ...ids.slice(0, 3).map((id) => `GET pluggy /accounts?itemId=${id}`)]);
  assert.deepEqual(writes(first).map((call) => call.split('?')[0]), Array(4).fill('POST outro /rest/v1/notification_log'), 'só o registro é gravado');
  assert.equal(await env.state(), before);

  const saved = await env.rows();
  assert.ok(saved.every((row) => row.kind === 'diag_cofrinho' && row.ref.length <= 200));
  const text = await env.text();
  for (const secret of secrets) assert.ok(!text.includes(secret), `gravou ${secret}: ${text}`);
  for (const line of [
    'conexao1 contas=1',
    'conexao1 conta1 tipo=CHECKING_ACCOUNT dados=sim reserva=sim reservas=2 com_valor=1 aplicado=sim saldo_x_aplicado=maior saldo_x_reserva=maior fechamento=mais_aplicado inclui_aplicado=nao inclui_reserva=incerto',
    'conexao2 conta1 tipo=CHECKING_ACCOUNT dados=sim reserva=nao reservas=- com_valor=- aplicado=sim saldo_x_aplicado=igual saldo_x_reserva=- fechamento=igual inclui_aplicado=sim inclui_reserva=-',
    'conexao3 contas=3',
    'conexao3 conta1 tipo=SAVINGS_ACCOUNT dados=nao reserva=- reservas=- com_valor=- aplicado=- saldo_x_aplicado=- saldo_x_reserva=- fechamento=- inclui_aplicado=- inclui_reserva=-',
    'conexao3 conta2 tipo=CHECKING_ACCOUNT dados=sim reserva=sim reservas=1 com_valor=1 aplicado=sim saldo_x_aplicado=menor saldo_x_reserva=menor fechamento=mais_reserva inclui_aplicado=nao inclui_reserva=nao',
    'conexao3 conta3 tipo=OUTRO dados=sim reserva=sim reservas=- com_valor=- aplicado=nao saldo_x_aplicado=- saldo_x_reserva=- fechamento=- inclui_aplicado=- inclui_reserva=-',
  ]) assert.ok(text.includes(line), `${line}\n${text}`);
  assert.deepEqual(env.logged, []);

  // Nas horas seguintes, o trabalho normal; a leitura não se repete.
  for (const hour of [12, 13]) assert.ok(accountsAsked(await env.cron(hour)) <= 1, `${hour}h`);
  assert.equal((await env.rows()).length, saved.length);
});

test('só roda numa hora de avisos que não seja 9h, 19h nem 21h: a sincronização não perde a vez nem gasta chamada', async (t) => {
  const env = await setup(t);
  for (const hour of [10, 12, 9, 19, 21]) {
    const calls = await env.cron(hour);
    assert.deepEqual(calls.filter((call) => call.includes('diag_cofrinho')), [], `${hour}h`);
  }
  assert.equal((await env.rows()).filter((row) => row.kind === 'diag_cofrinho').length, 0);
  await env.cron(23);
  assert.ok((await env.rows()).some((row) => row.kind === 'diag_cofrinho'));
});

test('uma conexão que falha fica registrada só com o código e as outras são lidas', async (t) => {
  const env = await setup(t, { pluggy: (id) => (id === ids[0] ? 500 : id === ids[1] ? new TypeError('mensagem secreta') : undefined) });
  await env.cron(11);
  const text = await env.text();
  for (const line of ['conexao1 falha=500', 'conexao2 falha=TypeError', 'conexao3 contas=3']) assert.ok(text.includes(line), `${line}\n${text}`);
  for (const secret of secrets) assert.ok(!text.includes(secret) && !env.logged.join('\n').includes(secret), `gravou ${secret}`);
});

test('cortada no meio, sem conseguir gravar o resultado, não se repete', async (t) => {
  let posts = 0;
  const env = await setup(t, { refuse: (request) => request.method === 'POST' && ++posts > 1 });
  await env.cron(11);
  assert.deepEqual((await env.rows()).map((row) => row.ref), ['000 inicio']);
  assert.ok(accountsAsked(await env.cron(13)) <= 1);
});

test('pior caso, seis conexões recusadas com 401 e tentadas de novo: cabe em 50 chamadas', async (t) => {
  const env = await setup(t, { connections: 6, pluggy: () => 401 });
  const calls = await env.cron(11);
  t.diagnostic(`pior caso da leitura: ${calls.length} chamadas`);
  assert.ok(calls.length <= 50, String(calls.length));
  assert.equal((await env.text()).match(/falha=401/g)?.length, 6);
});

for (const [name, options] of [['sem conseguir marcar o início', { refuse: (request) => request.method === 'POST' }], ['sem administrador configurado', { admin: null }],
  ['com administrador sem conta', { admin: 'outra@example.test' }]]) {
  test(`${name}, nada é lido`, async (t) => {
    const env = await setup(t, { admin: 'dono@example.test', ...options });
    const calls = await env.cron(11);
    assert.ok(accountsAsked(calls) <= 1);
    assert.equal((await env.rows()).filter((row) => row.kind === 'diag_cofrinho').length, 0);
  });
}
