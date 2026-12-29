// O painel de verdade (o que roda em produção, não o modo demonstração) contra o banco de mentira: contas fixas saem do
// histórico, o "não é" é lembrado e o orçamento sem valor vira referência. Dados fictícios.
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockSupabase, owner } from '../../supabase/mockRest.mjs';

register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[a-z]+$/i.test(specifier)) return next(specifier + '.ts', context);
    return next(specifier, context);
  }
  export async function load(url, context, next) {
    if (/\\.(svg|png|webp)(\\?.*)?$/.test(url)) return { format: 'module', source: 'export default ""', shortCircuit: true };
    return next(url, context);
  }`));
const { createSupabaseService } = await import('./supabase.ts');
const { todayInSaoPaulo, shiftMonth } = await import('../date.ts');

const url = 'http://supabase.ficticio';
const month = todayInSaoPaulo().slice(0, 7);
const day = (back, date) => `${shiftMonth(month, -back)}-${String(date).padStart(2, '0')}`;

/** The fake database doesn't do joined selects, which only the questions about payments use. */
const broken = (mock) => mock.failures.filter((failure) => !failure.startsWith('GET /rest/v1/bank_matches?'));

/** A browser with a signed-in session and a fetch that answers from the in-memory database. */
async function browser() {
  const mock = await mockSupabase();
  await mock.query("select set_config('request.jwt.claim.sub', $1, false)", [owner]);
  const user = { id: owner, email: 'ficticio@exemplo.test', aud: 'authenticated', role: 'authenticated' };
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: owner, exp: expires })}.x`,
    refresh_token: 'ficticio', expires_at: expires, expires_in: 3600, token_type: 'bearer', user };
  const stored = new Map();
  const storage = { getItem: (key) => stored.get(key) ?? (key === 'sb-supabase-auth-token' ? JSON.stringify(session) : null),
    setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  const fake = { window: globalThis, document: { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} },
    localStorage: storage, sessionStorage: storage, location: { hash: '', pathname: '/', search: '', href: 'http://app.ficticio/' },
    addEventListener() {}, removeEventListener() {},
    // The session would announce itself to other tabs and keep the process alive.
    BroadcastChannel: undefined,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const target = new URL(request.url);
      if (target.pathname.startsWith('/auth/v1/user')) return Response.json(user);
      return mock.fetch(target, request.method, request.headers, await request.text());
    } };
  const before = Object.fromEntries(Object.keys(fake).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(fake)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const restore = () => {
    for (const [name, descriptor] of Object.entries(before)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  };
  return { mock, restore };
}

test('the panel finds the fixed bills in the bank history, remembers "not a bill" and fills the budget', async () => {
  const { mock, restore } = await browser();
  try {
    const [{ id: account }] = await mock.query("insert into public.accounts(user_id, name) values ($1, 'Conta Fictícia') returning id", [owner]);
    const enter = (date, description, cents, category) => mock.query(`insert into public.transactions
      (user_id, account_id, occurred_on, description, amount_cents, kind, category, source) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [owner, account, date, description, cents, cents > 0 ? 'income' : 'expense', category, 'csv']);
    for (const [back, water, market] of [[5, 8420, 90000], [4, 9180, 95000], [3, 7960, 88000], [2, 10240, 250000], [1, 8890, 92000]]) {
      await enter(day(back, 1), 'MERCADO EXEMPLO', -market, 'Mercado');
      await enter(day(back, 27), 'SANEAMENTO EXEMPLO AGUA', -water, 'Moradia');
    }
    const service = createSupabaseService(url, 'anon-ficticia');
    let panel = await service.dashboard(month);
    assert.deepEqual(broken(mock), []);
    assert.equal(panel.failedParts?.includes('detected') ?? false, false, JSON.stringify(panel.failedParts));
    const bills = panel.recurrences.filter((rule) => rule.detected);
    assert.deepEqual(bills.map((rule) => [rule.description, rule.amount, Boolean(rule.autoRecord), rule.detected.variable]),
      [['Saneamento Exemplo Agua', -8890, false, true]]);
    const planned = panel.upcoming.filter((entry) => entry.recurrenceId === bills[0].id);
    assert.equal(planned.length, 1);
    assert.equal(planned[0].status, 'planned');
    // Five complete months: the odd one (R$ 2.602,40) doesn't move the median of R$ 1.008,90.
    assert.deepEqual(panel.budgetSource, { kind: 'estimate', months: 5 });
    assert.equal(panel.budget, 101000);
    // No subscription in this history: the screen lists none as counted.
    assert.deepEqual(panel.countedSubscriptions, []);
    // Nothing was written for any of this.
    assert.equal(Number((await mock.query('select count(*) as n from public.recurring_rules'))[0].n), 0);
    assert.equal(Number((await mock.query("select count(*) as n from public.transactions where source = 'recurring'"))[0].n), 0);

    await service.subscriptions.decide(bills[0].detected.key, 'ignored');
    panel = await service.dashboard(month);
    assert.deepEqual(broken(mock), []);
    assert.equal(panel.recurrences.some((rule) => rule.detected), false);
    assert.deepEqual(panel.dismissedBills?.map((bill) => bill.key), [bills[0].detected.key]);
  } finally {
    restore();
    await mock.db.close();
  }
});
