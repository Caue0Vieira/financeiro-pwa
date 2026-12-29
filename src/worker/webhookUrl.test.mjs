// A URL do webhook vale como senha: só o dono da sessão a lê, e ler não troca o token.
// Passa pelas rotas de verdade do Worker (carregadas pelo Vite), com um Supabase de mentira em memória.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashToken, open, seal } from './credentials.ts';
import { regenerateUrl } from '../frontend/regenerateUrl.ts';
import { storedWebhookToken, tokenColumns, writeCredentials } from './webhookUrl.ts';

const key = 'a1'.repeat(32);
const env = { SUPABASE_URL: 'https://supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'servico', PLUGGY_CREDENTIALS_KEY: key };
const users = { 'sessao-a': 'usuario-a', 'sessao-b': 'usuario-b', 'sessao-c': 'usuario-c' };
const app = 'https://app.test';

let vite, worker, rows, writes, logs;
/** Bancos conectados, se a Pluggy aceita criar webhook (o Passport recusa) e qual pedido ao banco falha. */
let banks, webhooks, fails;
const realFetch = globalThis.fetch;
const realError = console.error;

/** Só o que estas rotas usam: a API da Pluggy e, do PostgREST, pluggy_credentials e a contagem de bancos. */
async function supabase(input, init) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (url.hostname === 'api.pluggy.ai') {
    if (url.pathname === '/auth') return reply({ apiKey: 'chave' });
    if (url.pathname === '/webhooks') return webhooks ? reply({ id: 'wh-novo' }) : reply({ message: 'forbidden' }, 403);
    return reply({});
  }
  if (url.pathname === '/auth/v1/user') {
    const id = users[request.headers.get('authorization')?.replace('Bearer ', '')];
    return id ? reply({ id, email: `${id}@example.test` }) : reply({ message: 'invalid token' }, 401);
  }
  if (url.pathname === '/rest/v1/pluggy_items') return new Response(null, { status: 200, headers: { 'content-range': `*/${banks}` } });
  assert.equal(url.pathname, '/rest/v1/pluggy_credentials');
  if (fails?.(request.method, url)) return reply({ code: '57014', message: 'canceling statement' }, 500);
  const filters = [...url.searchParams].filter(([name]) => !['select', 'limit', 'on_conflict', 'columns'].includes(name));
  const matching = rows.filter((row) => filters.every(([name, value]) => (value.startsWith('neq.') ? value !== `neq.${row[name]}` : value === `eq.${row[name]}`)));
  if (request.method === 'POST') {
    const sent = await request.json();
    // Como no Postgres: o "not null" é conferido antes de olhar o conflito, também num upsert.
    if (!sent.webhook_token_hash) return reply({ code: '23502', message: 'null value in column "webhook_token_hash"' }, 400);
    writes.push(sent);
    const row = rows.find((entry) => entry.user_id === sent.user_id);
    if (row) Object.assign(row, sent);
    else rows.push(sent);
    return new Response(null, { status: 201 });
  }
  if (request.method === 'GET') {
    const single = request.headers.get('accept')?.includes('vnd.pgrst.object');
    if (!single) return reply(matching);
    return matching.length ? reply(matching[0]) : reply({ code: 'PGRST116', details: 'The result contains 0 rows', message: 'no rows' }, 406);
  }
  assert.equal(request.method, 'PATCH');
  const change = await request.json();
  writes.push(change);
  matching.forEach((row) => Object.assign(row, change));
  return new Response(null, { status: 204 });
}

const call = (path, session, method = 'GET') => worker.fetch(
  new Request(`${app}${path}`, { method, headers: session ? { authorization: `Bearer ${session}` } : {} }),
  env,
  { waitUntil: () => undefined },
);

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: fileURLToPath(new URL('../..', import.meta.url)), configFile: false, logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
  });
  worker = (await vite.ssrLoadModule('/src/worker/index.ts')).default;
});
after(async () => {
  globalThis.fetch = realFetch;
  console.error = realError;
  await vite?.close();
});

async function scenario() {
  writes = [];
  banks = 0;
  webhooks = false;
  fails = undefined;
  logs = [];
  globalThis.fetch = supabase;
  console.error = (...args) => logs.push(args.join(' '));
  rows = [
    { user_id: 'usuario-a', client_id: 'cliente-a', client_secret: await seal('segredo-ficticio', key, 'usuario-a'), webhook_id: null, ...(await tokenColumns('a'.repeat(64), key, 'usuario-a')) },
    // usuario-b é de antes da cópia cifrada: só o hash.
    { user_id: 'usuario-b', client_id: 'cliente-b', client_secret: await seal('segredo-ficticio', key, 'usuario-b'), webhook_id: null, webhook_token_hash: await hashToken('b'.repeat(64)), webhook_token_sealed: null },
  ];
}
const restore = () => {
  globalThis.fetch = realFetch;
  console.error = realError;
};

test('só o dono da sessão lê a URL do webhook; outro usuário não lê, e ler não troca o token', async (t) => {
  await scenario();
  t.after(restore);
  const own = await call('/api/pluggy/app/webhook-url', 'sessao-a');
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await own.json(), { url: `${app}/api/pluggy/webhook?t=${'a'.repeat(64)}` });

  for (const session of ['sessao-b', 'sessao-c']) {
    const other = await call('/api/pluggy/app/webhook-url?user_id=usuario-a', session);
    assert.equal(other.status, 404, session);
    assert.doesNotMatch(await other.text(), /a{32}/);
  }
  for (const session of [undefined, 'sessao-inventada']) {
    const anonymous = await call('/api/pluggy/app/webhook-url', session);
    assert.equal(anonymous.status, 401);
    assert.doesNotMatch(await anonymous.text(), /a{32}/);
  }
  assert.equal(writes.length, 0, 'ler nunca grava');
  assert.equal(logs.join(' ').includes('a'.repeat(32)), false, 'o token não vai para o log');
});

test('o estado da aplicação diz só se há URL guardada, sem token, hash ou cifrado', async (t) => {
  await scenario();
  t.after(restore);
  const a = await (await call('/api/pluggy/app', 'sessao-a')).text();
  assert.deepEqual(JSON.parse(a).own, { clientId: 'cliente-a', webhook: false, urlStored: true });
  assert.doesNotMatch(a, /v1\.|webhook_token|a{32}/);
  const b = await (await call('/api/pluggy/app', 'sessao-b')).json();
  assert.equal(b.own.urlStored, false);
});

test('gerar de novo troca só o token do próprio usuário, e a URL nova passa a ser a lida', async (t) => {
  await scenario();
  t.after(restore);
  const before = structuredClone(rows[0]);
  const made = await (await call('/api/pluggy/app/webhook-token', 'sessao-b', 'POST')).json();
  assert.match(made.url, /\/api\/pluggy\/webhook\?t=[0-9a-f]{64}$/);
  assert.deepEqual(rows[0], before, 'a linha de outro usuário não muda');
  const token = new URL(made.url).searchParams.get('t');
  assert.equal(rows[1].webhook_token_hash, await hashToken(token), 'o hash continua sendo a conferência');
  assert.equal(rows[1].webhook_token_sealed.includes(token), false, 'guardado cifrado');
  assert.deepEqual(await (await call('/api/pluggy/app/webhook-url', 'sessao-b')).json(), made);
});

/** Um `from("pluggy_credentials").select().eq().maybeSingle()` sobre uma linha. */
const oneRow = (row) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) });

test('a cópia cifrada não abre em outra conta e não vale se o hash mudou', async () => {
  const columns = await tokenColumns('c'.repeat(64), key, 'usuario-a');
  assert.equal(await storedWebhookToken(oneRow(columns), 'usuario-a', key), 'c'.repeat(64));
  assert.equal(await storedWebhookToken(oneRow(columns), 'usuario-b', key), null);
  assert.equal(await storedWebhookToken(oneRow({ ...columns, webhook_token_hash: await hashToken('outro') }), 'usuario-a', key), null);
  assert.equal(await storedWebhookToken(oneRow(null), 'usuario-a', key), null);
});

test('sem a migration aplicada, a gravação segue só com o hash; outros erros continuam erros', async () => {
  const sent = [];
  const missing = { code: 'PGRST204', message: "Could not find the 'webhook_token_sealed' column of 'pluggy_credentials' in the schema cache" };
  const saved = await writeCredentials({ webhook_token_hash: 'h', webhook_token_sealed: 's' }, async (row) => {
    sent.push(row);
    return { error: 'webhook_token_sealed' in row ? missing : null };
  });
  assert.equal(saved.error, null);
  assert.deepEqual(sent, [{ webhook_token_hash: 'h', webhook_token_sealed: 's' }, { webhook_token_hash: 'h' }]);
  const other = { code: '23505', message: 'duplicate key' };
  assert.equal((await writeCredentials({ webhook_token_sealed: 's' }, async () => ({ error: other }))).error, other);
});

const idA = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const save = (session, clientId, clientSecret = 'segredo-novo-ficticio') => worker.fetch(
  new Request(`${app}/api/pluggy/app`, {
    method: 'PUT', headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json', origin: app },
    body: JSON.stringify({ clientId, clientSecret }),
  }),
  env,
  { waitUntil: () => undefined },
);

test('trocar as credenciais de uma aplicação do Passport salva o segredo e mantém a URL colada', async (t) => {
  await scenario();
  t.after(restore);
  rows[0].client_id = idA;
  const before = structuredClone(rows[0]);
  const response = await save('sessao-a', idA);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), { own: { clientId: idA, webhook: false, urlStored: true } });
  assert.equal(rows[0].webhook_token_hash, before.webhook_token_hash);
  assert.equal(rows[0].webhook_token_sealed, before.webhook_token_sealed);
  assert.equal(await open(rows[0].client_secret, key, 'usuario-a'), 'segredo-novo-ficticio');

  // Quem ainda não tinha cadastro ganha hash e cópia.
  assert.equal((await save('sessao-c', otherId)).status, 200);
  const created = rows.find((row) => row.user_id === 'usuario-c');
  assert.ok(created.webhook_token_hash && created.webhook_token_sealed);
});

test('se a leitura do cadastro atual falha, salvar dá erro e não troca nada', async (t) => {
  await scenario();
  t.after(restore);
  rows[0].client_id = idA;
  webhooks = true;
  const before = structuredClone(rows);
  fails = (method, url) => method === 'GET' && url.searchParams.get('user_id') === 'eq.usuario-a';
  const response = await save('sessao-a', idA);
  assert.ok(response.status >= 500, String(response.status));
  assert.equal(writes.length, 0);
  assert.deepEqual(rows, before);

  // Lendo certo, outra aplicação com bancos conectados continua travada.
  fails = undefined;
  banks = 2;
  assert.equal((await save('sessao-a', otherId)).status, 409);
  assert.deepEqual(rows, before);
});

test('uma falha só na releitura final não desfaz nem esconde o que foi salvo', async (t) => {
  await scenario();
  t.after(restore);
  rows[0].client_id = idA;
  fails = (method, url) => method === 'GET' && url.searchParams.get('select') === '*';
  assert.equal((await save('sessao-a', idA)).status, 200);
  assert.equal(await open(rows[0].client_secret, key, 'usuario-a'), 'segredo-novo-ficticio');
});

test('uma cópia que não confere com o hash não conta como URL guardada', async (t) => {
  await scenario();
  t.after(restore);
  rows[0].webhook_token_hash = await hashToken('trocado-por-fora');
  assert.equal((await (await call('/api/pluggy/app', 'sessao-a')).json()).own.urlStored, false);
});

test('resposta perdida ao gerar não devolve URL nenhuma, e falha ao recarregar não desfaz o que deu certo', async () => {
  let reloads = 0;
  const reload = async () => { reloads++; };
  assert.equal(await regenerateUrl(async () => { throw new Error('rede'); }, reload), undefined);
  assert.equal(reloads, 1, 'o estado é relido também na falha: o servidor pode ter trocado');
  assert.equal(await regenerateUrl(async () => 'nova', async () => { throw new Error('rede'); }), 'nova');
});
