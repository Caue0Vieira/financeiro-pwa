// O plano grátis do Worker permite 50 chamadas externas por execução. Cada caminho do Worker de verdade é rodado
// contra um Supabase e uma Pluggy de mentira, contando cada chamada. Dados fictícios.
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
const { seal, hashToken } = await import('./credentials.ts');

const limit = 50;
const items = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const webhookToken = 'token-ficticio-com-mais-de-32-caracteres';
const key = 'ab'.repeat(32);
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const base64url = (bytes) => Buffer.from(bytes).toString('base64url');

/** Contas e cartões com `perAccount` lançamentos em 12 meses, 10 aplicações e, se pedido, faturas oficiais. */
function fakePluggy(perAccount, { banks = 2, cards = 3, bills = 0, page = 500, abroad = false } = {}) {
  const accounts = [
    ...Array.from({ length: banks }, (_, i) => i).map((i) => ({ id: `conta${i}`, type: 'BANK', name: `Conta ${i}`, balance: 1500 })),
    ...Array.from({ length: cards }, (_, i) => i).map((i) => ({ id: `cartao${i}`, type: 'CREDIT', name: `Cartao ${i}`, balance: 900,
      creditData: { balanceDueDate: '2027-01-05', creditLimit: 8000, availableCreditLimit: 7000 } })),
  ];
  const added = new Map();
  const transactions = (id) => [...(added.get(id) ?? []), ...Array.from({ length: perAccount }, (_, i) => ({
    id: `${id}-${i}`, date: `${day(i % 360)}T15:00:00.000Z`, description: `LOJA FICTICIA ${id} ${i % 80}`,
    amount: id.startsWith('cartao') ? 25 + (i % 40) : -(25 + (i % 40)), status: 'POSTED',
    // Compras em outra moeda: uma gravação a mais por sincronização ("Cobrança estranha").
    ...(abroad && id.startsWith('cartao') && i % 50 === 0 && { currencyCode: 'USD', amountInAccountCurrency: 5.5 * (25 + (i % 40)) }) }))];
  return {
    total: perAccount * accounts.length,
    add(id, row) { added.set(id, [...(added.get(id) ?? []), row]); },
    handle(url) {
      const path = url.pathname;
      if (path === '/auth') return { apiKey: 'ficticia' };
      if (path.startsWith('/items/')) return { id: path.split('/')[2], status: 'UPDATED', executionStatus: 'SUCCESS', products: ['ACCOUNTS', 'TRANSACTIONS', 'INVESTMENTS'], connector: { id: 1, name: 'Banco Inter' } };
      if (path === '/accounts') return { results: url.searchParams.get('itemId') === items[0] ? accounts : [] };
      if (path === '/bills') {
        return { totalPages: 1, results: Array.from({ length: bills }, (_, i) => ({
          id: `fatura-${url.searchParams.get('accountId')}-${i}`, dueDate: `${day(i * 30).slice(0, 7)}-05T00:00:00.000Z`, totalAmount: 900 })) };
      }
      if (path === '/v2/transactions') {
        const id = url.searchParams.get('accountId');
        const from = url.searchParams.get('dateFrom') ?? '';
        const at = Number(url.searchParams.get('after') ?? 0);
        const all = transactions(id).filter((tx) => tx.date.slice(0, 10) >= from);
        return { results: all.slice(at, at + page), next: at + page < all.length ? `?accountId=${id}&dateFrom=${from}&after=${at + page}` : null };
      }
      if (path === '/investments') return { totalPages: 1, results: Array.from({ length: 10 }, (_, i) => ({ id: `aplic${i}`, name: `CDB ficticio ${i}`, type: 'FIXED_INCOME', balance: 5000, amountOriginal: 4800, rate: 100, rateType: 'CDI', date: day(0), status: 'ACTIVE' })) };
      if (path.startsWith('/investments/')) return { totalPages: 1, results: [{ id: `${path.split('/')[2]}-m1`, type: 'BUY', amount: 4800, date: day(400) }] };
      return null;
    },
  };
}

async function environment({ perAccount = 600, ai = true, ...shape } = {}) {
  const supabase = await mockSupabase();
  const pluggy = fakePluggy(perAccount, shape);
  await supabase.db.query(`insert into public.pluggy_credentials(user_id,client_id,client_secret,webhook_token_hash) values ($1,$2,$3,$4)`,
    [owner, '55555555-5555-4555-8555-555555555555', await seal('segredo-ficticio-123', key, owner), await hashToken(webhookToken)]);

  const realFetch = globalThis.fetch;
  const counted = [];
  // Espera de segundos é nova tentativa de uma leitura recusada por falta de chamada.
  const realTimeout = globalThis.setTimeout;
  const waits = [];
  globalThis.setTimeout = (run, ms, ...rest) => {
    // O banco de teste (PGlite) arma relógios próprios do Postgres numa máquina carregada: não são espera do app.
    const stack = ms >= 1000 ? new Error().stack : "";
    if (ms >= 1000 && !stack.includes("__setitimer_js") && !stack.split("\n")[2]?.includes("pglite")) waits.push(ms);
    return realTimeout(run, ms, ...rest);
  };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    counted.push(`${request.method} ${url.hostname.split('.')[0]}${url.pathname}`);
    if (url.hostname === 'supabase.ficticio') return supabase.fetch(url, request.method, request.headers, await request.text());
    if (url.hostname === 'api.pluggy.ai') {
      const body = pluggy.handle(url);
      return body ? Response.json(body) : new Response('{}', { status: 404 });
    }
    if (url.hostname === 'api.bcb.gov.br') return Response.json([{ data: '28/12/2026', valor: '0.045' }]);
    if (url.hostname.includes('tesourotransparente')) return new Response('Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\nTesouro Selic;01/03/2029;28/12/2026;0,05;0,06;15000,00;14990,00;14990,00\n');
    if (url.hostname === 'fcm.googleapis.com') return new Response(null, { status: 201 });
    throw new Error(`rede não esperada: ${url.hostname}`);
  };

  let aiCalls = 0;
  const env = {
    SUPABASE_URL: 'http://supabase.ficticio', SUPABASE_SERVICE_ROLE_KEY: 'service-ficticia', PLUGGY_CREDENTIALS_KEY: key,
    ...(ai && { AI: { run: async (_model, input) => {
      aiCalls++;
      const count = input.messages[1].content.split('\n').filter((line) => /^\d+\. /.test(line)).length;
      // Categorias variadas: o pior caso de gravações de um lote.
      const names = ['Mercado', 'Alimentação', 'Transporte', 'Saúde', 'Moradia', 'Assinaturas', 'Compras', 'Lazer', 'Educação'];
      return { response: { items: Array.from({ length: count }, (_, i) => ({ i, category: names[i % names.length] })) } };
    } } }),
  };

  /** Runs one invocation and returns its requests and answer. */
  async function invoke(path, { body, headers = {}, scheduled } = {}) {
    counted.length = 0;
    const pending = [];
    const context = { waitUntil: (promise) => pending.push(promise) };
    let response;
    if (scheduled) await worker.scheduled({ scheduledTime: Date.parse(scheduled) }, env, context);
    else {
      response = await worker.fetch(new Request(`https://app.ficticio${path}`, {
        method: 'POST', headers: { authorization: 'Bearer x', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}),
      }), env, context);
    }
    const answer = response ? await response.json() : null;
    await Promise.all(pending);
    return { calls: counted.length, list: [...counted], status: response?.status, answer };
  }
  const count = async (sql, params) => Number((await supabase.query(sql, params))[0].n);
  const within = (label, result) => {
    assert.ok(result.calls <= limit, `${label}: ${result.calls} chamadas\n${result.list.join('\n')}`);
    assert.deepEqual(supabase.failures, [], label);
    assert.deepEqual(waits, [], `${label}: esperando para tentar de novo`);
  };
  return { supabase, pluggy, env, invoke, count, within, aiCalls: () => aiCalls, close: () => { globalThis.fetch = realFetch; globalThis.setTimeout = realTimeout; return supabase.db.close(); } };
}

/** Um aparelho inscrito, para os caminhos que também mandam avisos. */
async function device(supabase) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  await supabase.db.query(`insert into public.push_subscriptions(user_id,endpoint,p256dh,auth,preferences) values ($1,'https://fcm.googleapis.com/fcm/send/ficticio',$2,$3,$4)`,
    [owner, base64url(await crypto.subtle.exportKey('raw', pair.publicKey)), base64url(crypto.getRandomValues(new Uint8Array(16))),
      JSON.stringify({ billDue: true, invoiceClosing: true, largeExpense: true, largeExpenseMin: 100, monthlySummary: true, subscriptions: true, budgets: true })]);
}
async function vapid(env) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  env.VAPID_PUBLIC_KEY = base64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  env.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;
}

/** Sincroniza até não sobrar nada, conferindo o limite a cada chamada. */
async function drain(env, first) {
  let result = first;
  let rounds = 1;
  while (result.answer.partial) {
    result = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
    assert.equal(result.status, 200, JSON.stringify(result.answer));
    env.within(`sincronizar, parte ${++rounds}`, result);
    assert.ok(rounds < 6, 'a importação não termina');
  }
  return rounds;
}

test('primeira conexão, Sincronizar, categorização e agendamentos ficam dentro de 50 chamadas', async (t) => {
  const env = await environment();
  t.after(env.close);
  const first = await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } });
  assert.equal(first.status, 200, JSON.stringify(first.answer));
  env.within('primeira conexão', first);
  const rounds = await drain(env, first);
  t.diagnostic(`primeira conexão: ${first.calls} chamadas, ${rounds} execução(ões)`);
  assert.equal(await env.count('select count(*) as n from public.transactions'), env.pluggy.total, 'tudo importado');
  assert.equal(await env.count("select count(*) as n from public.pluggy_items where history_synced_at is not null and last_synced_at is not null"), 1);
  assert.equal(await env.count('select count(*) as n from public.cards where closing_day is not null and bill_balance_cents = 90000'), 3);

  env.pluggy.add('conta0', { id: 'novo', date: `${day(0)}T15:00:00.000Z`, description: 'COISA NOVA', amount: -50, status: 'POSTED' });
  const again = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
  env.within('sincronizar de novo', again);
  assert.equal(again.answer.inserted, 1);
  assert.equal(again.answer.partial, undefined);
  t.diagnostic(`sincronizar: ${again.calls} chamadas`);

  const legacy = await env.invoke('/api/pluggy/sync');
  env.within('sincronização das versões antigas', legacy);
  const afterImport = await env.invoke('/api/categorize');
  env.within('categorizar depois de importar arquivo', afterImport);

  // 12h em São Paulo (15h UTC): hora par, sincroniza o banco e passa a IA.
  const even = await env.invoke('', { scheduled: '2026-12-29T15:00:00Z' });
  env.within('agendamento par com IA', even);
  t.diagnostic(`agendamento par: ${even.calls} chamadas`);
});

for (const [banks, cards, perAccount] of [[1, 3, 1200], [2, 2, 2500]]) {
  test(`primeira leitura com faturas, ${banks} conta(s) e ${cards} cartões com ${perAccount} lançamentos, fica dentro de 50 chamadas`, async (t) => {
    const env = await environment({ banks, cards, perAccount, bills: 6, abroad: true });
    t.after(env.close);
    const first = await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } });
    env.within('primeira conexão', first);
    await drain(env, first);
    const again = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
    env.within('sincronizar de novo', again);
    assert.equal(await env.count('select count(*) as n from public.transactions'), env.pluggy.total);
    assert.equal(await env.count('select count(*) as n from public.cards where bills_read_at is not null'), cards);
    assert.ok(await env.count('select count(*) as n from public.card_bills') >= 5 * cards);
    assert.ok(await env.count('select count(*) as n from public.foreign_charges') > 0);
  });
}

test('um histórico grande demais para uma execução continua na seguinte, sem perder nem repetir nada', async (t) => {
  // Páginas menores: o que passa do limite é a quantidade de páginas, sem precisar de tantos lançamentos.
  const env = await environment({ perAccount: 1500, page: 100 });
  t.after(env.close);
  const first = await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } });
  env.within('primeira conexão grande', first);
  assert.equal(first.answer.partial, true);
  assert.equal(await env.count('select count(*) as n from public.pluggy_items where history_synced_at is not null'), 0);
  const rounds = await drain(env, first);
  t.diagnostic(`75 páginas de lançamentos: ${rounds} execuções`);
  assert.equal(await env.count('select count(*) as n from public.transactions'), env.pluggy.total);
  assert.equal(await env.count('select count(distinct external_id) as n from public.transactions'), env.pluggy.total);
  assert.equal(await env.count('select count(*) as n from public.pluggy_items where history_synced_at is not null'), 1);
});

test('sem IA e nas horas de avisos, com aparelho inscrito, o agendamento também cabe', async (t) => {
  const env = await environment({ ai: false, perAccount: 300 });
  t.after(env.close);
  await vapid(env.env);
  await device(env.supabase);
  await drain(env, await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } }));
  const even = await env.invoke('', { scheduled: '2026-12-29T15:00:00Z' });
  env.within('agendamento par sem IA', even);
  // 21h e 9h em São Paulo: avisos, limpeza do registro, cotações.
  for (const scheduled of ['2026-12-30T00:00:00Z', '2027-01-02T12:00:00Z']) {
    const odd = await env.invoke('', { scheduled });
    env.within(`agendamento ímpar ${scheduled}`, odd);
    t.diagnostic(`agendamento ímpar ${scheduled}: ${odd.calls} chamadas`);
  }
});

test('na primeira segunda-feira do mês, com o aviso de aporte, o agendamento continua em 50 chamadas', async (t) => {
  const env = await environment({ ai: false, perAccount: 300 });
  t.after(env.close);
  await vapid(env.env);
  await device(env.supabase);
  await drain(env, await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } }));
  // 9h, 12h e 21h em São Paulo.
  for (const scheduled of ['2027-01-04T12:00:00Z', '2027-01-04T15:00:00Z', '2027-01-05T00:00:00Z']) {
    const result = await env.invoke('', { scheduled });
    env.within(`agendamento ${scheduled}`, result);
    t.diagnostic(`aporte ${scheduled}: ${result.calls} chamadas`);
  }
  assert.equal(await env.count("select count(*) as n from public.notification_log where kind='contribution_day'"), 1);
});

test('sininho sem aparelho: o banco sincroniza primeiro; às 9h e 19h a lista tem a vez dela', async (t) => {
  const env = await environment({ ai: false, perAccount: 300 });
  t.after(env.close);
  await drain(env, await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } }));
  await env.supabase.db.query(`insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status)
    select $1, id, '2026-12-31', 'Energia ficticia', -100, 'expense', 'Casa', 'planned' from public.accounts limit 1`, [owner]);
  const listed = () => env.count("select count(*) as n from public.notices where kind='bill_due' and title is not null");
  const synced = (result) => result.list.includes('PATCH supabase/rest/v1/pluggy_items');
  const positions = (result) => ({ audience: result.list.findIndex((call) => call.endsWith('/rpc/notice_audience')),
    firstBank: result.list.findIndex((call) => call.startsWith('GET api/items/')), lastBank: result.list.findLastIndex((call) => call.startsWith('GET api/')) });

  // 11h em São Paulo, com 10 aplicações: a sincronização usa quase tudo e a lista espera.
  env.within('cotações pela primeira vez', await env.invoke('', { scheduled: '2026-12-30T14:00:00Z' }));
  const heavy = await env.invoke('', { scheduled: '2026-12-30T16:00:00Z' });
  env.within('ímpar com sincronização pesada', heavy);
  assert.ok(synced(heavy));
  assert.equal(positions(heavy).audience, -1);
  assert.equal(await listed(), 0);
  t.diagnostic(`ímpar sem aparelho, sincronização pesada: ${heavy.calls} chamadas, lista adiada`);

  // 19h: a lista primeiro, e o banco ainda sincroniza com o que resta.
  const turn = await env.invoke('', { scheduled: '2026-12-30T22:00:00Z' });
  env.within('a vez da lista', turn);
  const order = positions(turn);
  assert.ok(order.audience >= 0 && order.audience < order.firstBank, turn.list.join('\n'));
  assert.ok(synced(turn));
  assert.equal(await listed(), 1);
  assert.equal(await env.count("select count(*) as n from public.pluggy_items where investments_status = 'error'"), 0);
  t.diagnostic(`ímpar sem aparelho, vez da lista: ${turn.calls} chamadas`);

  // Sincronização leve: a lista usa o que sobrou, depois do banco. Com a folga de 4 chamadas do agendamento,
  // "leve" é sem cartões e sem aplicações; com cartões a lista espera as 9h ou 19h.
  const handle = env.pluggy.handle.bind(env.pluggy);
  env.pluggy.handle = (url) => {
    if (url.pathname === '/investments') return { totalPages: 1, results: [] };
    const body = handle(url);
    return url.pathname === '/accounts' ? { results: body.results.filter((account) => account.type === 'BANK') } : body;
  };
  const light = await env.invoke('', { scheduled: '2026-12-30T18:00:00Z' });
  env.within('ímpar com sincronização leve', light);
  assert.ok(positions(light).audience > positions(light).lastBank, light.list.join('\n'));
  t.diagnostic(`ímpar sem aparelho, sincronização leve: ${light.calls} chamadas`);
});

test('o webhook cabe em 50 chamadas, mesmo trazendo a conexão inteira', async (t) => {
  const env = await environment();
  t.after(env.close);
  await vapid(env.env);
  await device(env.supabase);
  await env.supabase.db.query(`insert into public.pluggy_items(user_id,item_id,connector_name,own_app) values ($1,$2,'Banco Inter',true)`, [owner, items[0]]);
  const webhook = (event, id) => env.invoke('/api/pluggy/webhook', {
    headers: { 'x-webhook-token': webhookToken }, body: { event, eventId: id, itemId: items[0], accountId: 'cartao0', transactionIds: ['cartao0-1'] },
  });
  for (const [index, event] of ['item/updated', 'transactions/created', 'item/updated'].entries()) {
    const result = await webhook(event, `evento-${index}`);
    assert.equal(result.status, 200);
    env.within(`webhook ${event}`, result);
    t.diagnostic(`webhook ${event}: ${result.calls} chamadas`);
  }
  assert.equal(await env.count('select count(*) as n from public.transactions'), env.pluggy.total);
  for (const event of ['transactions/updated', 'transactions/deleted', 'item/error']) env.within(`webhook ${event}`, await webhook(event, event));
});

test('duas sincronizações ao mesmo tempo não pedem o mesmo lote para a IA', async (t) => {
  const env = await environment({ perAccount: 0 });
  t.after(env.close);
  const account = (await env.supabase.query("insert into public.accounts(user_id,name) values ($1,'Banco') returning id", [owner]))[0].id;
  for (let i = 0; i < 5; i++) {
    await env.supabase.query(`insert into public.transactions(user_id,account_id,occurred_on,description,amount_cents,kind,category,status,source,external_id)
      values ($1,$2,current_date,$3,-100,'expense','Sem categoria','confirmed','pluggy',$3)`, [owner, account, `LOJA ${i}`]);
  }
  await Promise.all([env.invoke('/api/categorize'), env.invoke('/api/categorize'), env.invoke('/api/categorize')]);
  assert.equal(env.aiCalls(), 1);
});

test('o que falha numa sincronização fica registrado para a tela: etapa e código, sem mensagem', async (t) => {
  const env = await environment({ perAccount: 3, ai: false });
  t.after(env.close);
  await env.supabase.db.query(`insert into public.pluggy_items(user_id,item_id,connector_name,own_app) values ($1,$2,'Banco Inter',true)`, [owner, items[0]]);
  const answer = env.pluggy.handle;
  env.pluggy.handle = (url) => (url.pathname === '/v2/transactions' ? null : answer(url));
  const failed = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
  assert.ok(failed.status >= 400, String(failed.status));
  env.pluggy.handle = answer;
  const fine = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
  assert.equal(fine.status, 200);
  const rows = await env.supabase.query('select item_id, stage, code from public.sync_errors order by id');
  assert.deepEqual(rows, [{ item_id: items[0], stage: 'sync', code: 'pluggy_404' }]);
});

test('parcela anunciada para frente entra como prevista e não conta duas vezes quando chega', async (t) => {
  const env = await environment({ perAccount: 0, ai: false });
  t.after(env.close);
  await env.supabase.db.query(`insert into public.pluggy_items(user_id,item_id,connector_name,own_app) values ($1,$2,'Banco Inter',true)`, [owner, items[0]]);
  const sync = async () => {
    const result = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
    assert.equal(result.status, 200, JSON.stringify(result.answer));
    env.within('parcelas', result);
  };
  const parcel = (id, number, date, status, amount = 100) => ({ id, date: `${date}T12:00:00.000Z`, description: 'LOJA PARCELADA', amount, status,
    creditCardMetadata: { installmentNumber: number, totalInstallments: 3 } });
  const next = day(-20), later = day(-50);
  let bank = [parcel('p1', 1, day(10), 'POSTED'), parcel('p2', 2, next, 'PENDING'), parcel('p3', 3, later, 'PENDING')];
  const answer = env.pluggy.handle;
  env.pluggy.handle = (url) => (url.pathname === '/v2/transactions'
    ? { results: url.searchParams.get('accountId') === 'cartao0' ? bank : [], next: null } : answer(url));
  const stored = async () => (await env.supabase.query(
    'select external_id, status, installment_number as n, amount_cents::int as cents from public.transactions order by installment_number, external_id'))
    .map((row) => [row.n, row.external_id, row.status, row.cents]);

  await sync();
  assert.deepEqual(await stored(), [[1, 'p1', 'confirmed', -10000], [2, 'p2', 'planned', -10000], [3, 'p3', 'planned', -10000]]);
  // A segunda chega com outro id e um centavo a mais; a terceira, com o mesmo id.
  bank = [bank[0], parcel('p2-feita', 2, day(1), 'POSTED', 100.01), parcel('p3', 3, day(0), 'POSTED')];
  await sync();
  await sync();
  assert.deepEqual(await stored(), [[1, 'p1', 'confirmed', -10000], [2, 'p2-feita', 'confirmed', -10001], [3, 'p3', 'confirmed', -10000]]);
});

test('uma conta grande demais para uma execução não fica pela metade para sempre, e o banco só é pedido uma vez', async () => {
  const env = await environment({ perAccount: 0, banks: 1, cards: 0, ai: false });
  for (let i = 0; i < 16000; i++) env.pluggy.add('conta0', { id: 't' + i, date: `${day(i % 360)}T15:00:00.000Z`, description: 'ITEM ' + (i % 7), amount: -10 - (i % 50), status: 'POSTED' });
  // Depois do primeiro pedido de atualização, a Pluggy diz que o banco acabou de mandar os dados.
  let updatedAt;
  const handle = env.pluggy.handle.bind(env.pluggy);
  env.pluggy.handle = (url) => {
    const body = handle(url);
    return updatedAt && url.pathname.startsWith('/items/') ? { ...body, lastUpdatedAt: updatedAt } : body;
  };
  let result = await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } });
  const answers = [result.answer];
  let refreshes = 0;
  while (answers.at(-1).partial && answers.length < 5) {
    result = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
    assert.ok(result.calls <= limit);
    refreshes += result.list.filter((call) => call.startsWith('PATCH api/items/')).length;
    updatedAt = new Date().toISOString();
    answers.push(result.answer);
  }
  assert.equal(answers.at(-1).partial, undefined, 'termina');
  assert.match(answers.at(-1).warning, /lançamentos demais/);
  const marked = async () => env.count('select count(*)::int n from public.pluggy_accounts where history_incomplete');
  assert.equal(await marked(), 1, 'a conta fica marcada');
  assert.ok(refreshes <= 1, `${refreshes} pedidos de atualização ao banco`);
  // O que é novo continua entrando.
  env.pluggy.add('conta0', { id: 'novo', date: `${day(0)}T15:00:00.000Z`, description: 'COISA NOVA', amount: -50, status: 'POSTED' });
  const next = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
  assert.equal(await env.count("select count(*)::int n from public.transactions where external_id = 'novo'"), 1);
  assert.equal(next.answer.partial, undefined);
  assert.equal(await marked(), 1, 'e continua marcada');
  await env.close();
});

test('duas contas e sete cartões com posições zeradas: os investimentos não estouram o limite', async () => {
  const env = await environment({ perAccount: 30, banks: 2, cards: 7, ai: false });
  const position = (i, extra) => ({ id: `aplic${i}`, name: `CDB ficticio ${i}`, type: 'FIXED_INCOME', balance: 5000, amountOriginal: 4800, date: day(0), status: 'ACTIVE', ...extra });
  const handle = env.pluggy.handle.bind(env.pluggy);
  let positions = Array.from({ length: 10 }, (_, i) => position(i));
  env.pluggy.handle = (url) => (url.pathname === '/investments' ? { totalPages: 1, results: positions } : handle(url));
  await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } });
  for (let i = 0; i < 3; i++) await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
  positions = positions.map((row, i) => (i < 6 ? position(i, { balance: 0, status: 'TOTAL_WITHDRAWAL' }) : row));
  for (let i = 0; i < 3; i++) {
    const result = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
    env.within('sincronizar', result);
    assert.notEqual(result.answer.investments.status, 'error');
  }
  await env.close();
});

for (const accounts of [5, 6]) {
  test(`conexão com ${accounts} contas e 6 cartões: o Sincronizar continua trazendo os investimentos, dentro de 50 chamadas`, async (t) => {
    const env = await environment({ banks: accounts, cards: 6, perAccount: 100 });
    t.after(env.close);
    await drain(env, await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } }));
    await env.supabase.db.query("update public.pluggy_items set investments_status = null");
    const again = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
    env.within('sincronizar de novo', again);
    t.diagnostic(`${accounts}+6: ${again.calls} chamadas`);
    assert.equal(await env.count("select count(*) as n from public.pluggy_items where investments_status = 'synced'"), 1);
  });
}

// Banco religado: os mesmos lançamentos voltam com ids novos. Quase tudo parece novo e a proteção lê as contas irmãs.
for (const [banks, cards, perAccount, abroad] of [[6, 6, 100], [2, 0, 6000], [6, 6, 100, true]]) {
  test(`banco religado, ${banks} conta(s) e ${cards} cartões com ${perAccount} lançamentos${abroad ? ', compras em dólar com outra cotação' : ''}: nada entra de novo, dentro de 50 chamadas`, async (t) => {
    const env = await environment({ banks, cards, perAccount, abroad, ai: false });
    t.after(env.close);
    await drain(env, await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } }));
    const total = () => env.count('select count(*) as n from public.transactions');
    assert.equal(await total(), env.pluggy.total);
    await env.supabase.query("update public.transactions set external_id = 'antigo-' || external_id");
    if (abroad) {
      await env.supabase.query("update public.foreign_charges set external_id = 'antigo-' || external_id");
      await env.supabase.query("update public.transactions set amount_cents = amount_cents - 70 where external_id in (select external_id from public.foreign_charges)");
    }
    // A conexão nova é registrada depois de tudo o que já está gravado.
    await env.supabase.query('update public.pluggy_items set created_at = now()');
    const run = async (label) => {
      const first = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
      env.within(label, first);
      const rounds = await drain(env, first);
      assert.equal(await total(), env.pluggy.total, `${label}: nada repetido`);
      t.diagnostic(`${label} ${banks}+${cards}x${perAccount}: ${first.calls} chamadas, ${rounds} execução(ões)`);
    };
    // A conexão que já tinha lido o histórico antes desta proteção: janela curta.
    await run('já lida');
    // A conexão nova, lendo o ano inteiro por cima do que já está.
    await env.supabase.query('update public.pluggy_items set history_synced_at = null, last_synced_at = null');
    await env.supabase.query('update public.pluggy_accounts set synced_at = null');
    await run('primeira leitura');
    const marked = await env.count('select count(*)::int n from public.pluggy_accounts where history_incomplete');
    assert.equal(marked, 0, 'nenhuma conta ficou incompleta');
  });
}

// Fora do orçamento do Worker ficam a conferência do diagnóstico do administrador (1 por agendamento) e a gravação de
// sync_errors (1 por sincronização que falhou: duas tentativas da fila e a do horário). Aqui elas também são contadas.
const evenHour = '2026-12-29T15:00:00Z'; // 12h em São Paulo
const contributionHour = '2027-01-04T15:00:00Z'; // o mesmo, na primeira segunda-feira do mês (aviso de aporte)

/** O agendamento como em produção com o administrador configurado e o diagnóstico já feito. */
async function cronEnvironment(shape) {
  const env = await environment(shape);
  env.env.ADMIN_EMAILS = 'dono@example.test';
  await env.supabase.query("insert into public.notification_log(user_id,kind,ref) values ($1,'diag_cofrinho','000 inicio')", [owner]);
  return env;
}

for (const [synced, when] of [[false, evenHour], [true, evenHour], [false, contributionHour], [true, contributionHour]]) {
  test(`pior caso do agendamento em ${when.slice(0, 10)}, ${synced ? 'conexão já importada' : 'primeira importação'}: faturas falhando e duas tentativas na fila, TODAS as chamadas em 50 ou menos`, async (t) => {
    const env = await cronEnvironment({ bills: 6, abroad: true });
    t.after(env.close);
    await env.supabase.db.query(`insert into public.pluggy_items(user_id,item_id,connector_name,own_app) values ($1,$2,'Banco Inter',true)`, [owner, items[0]]);
    if (synced) await drain(env, await env.invoke(`/api/pluggy/items/${items[0]}/sync`));
    const handle = env.pluggy.handle.bind(env.pluggy);
    env.pluggy.handle = (url) => (url.pathname === '/bills' ? null : handle(url));
    let worst = 0, errors = 0;
    for (let run = 1; run <= 4; run++) {
      for (const id of ['tentativa-1', 'tentativa-2']) {
        await env.supabase.query(`insert into public.pluggy_event_retries(event_id,user_id,payload,attempts) values ($1,$2,$3,0)
          on conflict (event_id) do nothing`, [`${id}-${run}`, owner, JSON.stringify({ event: 'item/updated', eventId: `${id}-${run}`, itemId: items[0] })]);
      }
      const result = await env.invoke('', { scheduled: when });
      env.within(`agendamento ${run}`, result);
      const outside = result.list.filter((call) => call.includes('/sync_errors') || call.includes('/notification_log')).length;
      if (result.calls > worst) [worst, errors] = [result.calls, outside - 1];
    }
    t.diagnostic(`pior agendamento: ${worst} chamadas, ${errors} gravações de sync_errors`);
    assert.ok(errors >= 1, `o teste precisa chegar às gravações fora da conta: ${errors}`);
    assert.ok(await env.count('select count(*)::int n from public.foreign_charges') > 0, 'compras em outra moeda gravadas');
  });
}

// O agendamento tem menos chamadas que o botão: o que não cabe numa rodada precisa terminar nas seguintes.
for (const [name, shape, start] of [
  ['primeira importação grande (75 páginas)', { perAccount: 1500, page: 100 }, 'cron'],
  ['primeira importação com faturas, 2 contas e 2 cartões de 2500', { banks: 2, cards: 2, perAccount: 2500, bills: 6 }, 'cron'],
  // Até aqui cabe. Com 6 contas e 6 cartões os investimentos só vêm pelo Sincronizar e pelo webhook, que têm 48.
  ['5 contas e 5 cartões, investimentos', { banks: 5, cards: 5, perAccount: 100 }, 'app'],
]) {
  test(`só pelo agendamento: ${name} termina em rodadas seguintes`, async (t) => {
    const env = await cronEnvironment(shape);
    t.after(env.close);
    if (start === 'app') {
      await drain(env, await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } }));
      await env.supabase.db.query('update public.pluggy_items set investments_status = null');
    } else {
      await env.supabase.db.query(`insert into public.pluggy_items(user_id,item_id,connector_name,own_app) values ($1,$2,'Banco Inter',true)`, [owner, items[0]]);
    }
    const done = async () => await env.count("select count(*) as n from public.pluggy_items where history_synced_at is not null and investments_status = 'synced'") === 1
      && await env.count('select count(*) as n from public.transactions') === env.pluggy.total;
    let runs = 0, worst = 0;
    while (!await done()) {
      assert.ok(++runs <= 10, 'o agendamento não termina');
      const result = await env.invoke('', { scheduled: evenHour });
      env.within(`agendamento ${runs}`, result);
      worst = Math.max(worst, result.calls);
    }
    assert.equal(await env.count('select count(*)::int n from public.pluggy_accounts where history_incomplete'), 0);
    t.diagnostic(`${name}: ${runs} rodada(s), pior ${worst} chamadas`);
  });
}

test('o dinheiro guardado vem na leitura das contas: nenhuma chamada a mais', async () => {
  const held = { hasReservedBalance: true, reservedBalances: [{ name: 'Reserva ficticia', availableAmounts: [{ amount: 250, currencyCode: 'BRL' }] }] };
  const calls = [];
  for (const bankData of [undefined, held]) {
    const env = await environment({ perAccount: 30, ai: false });
    const handle = env.pluggy.handle.bind(env.pluggy);
    env.pluggy.handle = (url) => {
      const body = handle(url);
      if (url.pathname !== '/accounts') return body;
      return { results: body.results.map((account) => (account.type === 'BANK' ? { ...account, bankData } : account)) };
    };
    await env.invoke('/api/pluggy/items', { body: { itemId: items[0] } });
    const again = await env.invoke(`/api/pluggy/items/${items[0]}/sync`);
    env.within('sincronizar', again);
    calls.push(again.calls);
    assert.equal(await env.count('select count(*)::int n from public.pluggy_accounts where reserved_parts is not null'), bankData ? 2 : 0);
    await env.close();
  }
  assert.equal(calls[1], calls[0]);
});
