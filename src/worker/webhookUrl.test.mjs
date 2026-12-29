// A URL do webhook vale como senha: só o dono da sessão a lê, e ler não troca o token.
// Passa pelas rotas de verdade do Worker (carregadas pelo Vite), com um Supabase de mentira em memória.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashToken, seal } from './credentials.ts';
import { storedWebhookToken, tokenColumns, writeCredentials } from './webhookUrl.ts';

const key = 'a1'.repeat(32);
const env = { SUPABASE_URL: 'https://supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'servico', PLUGGY_CREDENTIALS_KEY: key };
const users = { 'sessao-a': 'usuario-a', 'sessao-b': 'usuario-b', 'sessao-c': 'usuario-c' };
const app = 'https://app.test';

let vite, worker, rows, writes, logs;
const realFetch = globalThis.fetch;
const realError = console.error;

/** Só o que estas rotas usam do PostgREST: filtro por igualdade, leitura e gravação em pluggy_credentials. */
async function supabase(input, init) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (url.pathname === '/auth/v1/user') {
    const id = users[request.headers.get('authorization')?.replace('Bearer ', '')];
    return id ? reply({ id, email: `${id}@example.test` }) : reply({ message: 'invalid token' }, 401);
  }
  assert.equal(url.pathname, '/rest/v1/pluggy_credentials');
  const filters = [...url.searchParams].filter(([name]) => !['select', 'limit', 'on_conflict', 'columns'].includes(name));
  const matching = rows.filter((row) => filters.every(([name, value]) => value === `eq.${row[name]}`));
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
