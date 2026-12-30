// O painel de verdade (createSupabaseService) contra o banco de mentira, com sessão e navegador falsos.
import { register } from 'node:module';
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
export const { createSupabaseService } = await import('./supabase.ts');
export const { todayInSaoPaulo, shiftMonth } = await import('../date.ts');

export const url = 'http://supabase.ficticio';
export const month = todayInSaoPaulo().slice(0, 7);
export const day = (back, date) => `${shiftMonth(month, -back)}-${String(date).padStart(2, '0')}`;

/** The fake database doesn't do joined selects, which only the questions about payments use. */
export const broken = (mock) => mock.failures.filter((failure) => !failure.startsWith('GET /rest/v1/bank_matches?'));

/** A `rewrite` that answers the panel's joined read of the bank matches from the same database. */
export async function joinedMatches(target, request, answer, mock) {
  if (target.pathname !== '/rest/v1/bank_matches' || request.method !== 'GET') return answer();
  const wanted = /month\.eq\.(\d{4}-\d{2}-\d{2})/.exec(target.searchParams.get('or'))[1];
  return Response.json(await mock.query(`select m.id, m.kind, m.status, m.transaction_id, m.card_id, m.recurring_rule_id,
      m.month::text as month, m.reason, m.confirmed_at, m.created_at, json_build_object('occurred_on', t.occurred_on::text,
        'description', t.description, 'amount_cents', t.amount_cents, 'account_id', t.account_id) as transactions
    from public.bank_matches m join public.transactions t on t.id = m.transaction_id
    where m.status = 'suggested' or m.month = $1 order by m.created_at desc limit 200`, [wanted]));
}

/** A browser with a signed-in session and a fetch that answers from the in-memory database. */
export async function browser(rewrite) {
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
      const answer = async () => mock.fetch(target, request.method, request.headers, await request.text());
      return rewrite ? rewrite(target, request, answer, mock) : answer();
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

/**
 * One fictitious account with what the case needs: `enter` adds what the bank brought, `rule` a bill
 * typed by hand. Runs `check` with the real service and takes the browser down.
 */
export async function withPanel(setup, check, rewrite) {
  const { mock, restore } = await browser(rewrite);
  try {
    const [{ id: account }] = await mock.query("insert into public.accounts(user_id, name) values ($1, 'Conta Fictícia') returning id", [owner]);
    const enter = (date, description, cents, category = 'Sem categoria', { source = 'csv', rule = null } = {}) => mock.query(`insert into public.transactions
      (user_id, account_id, occurred_on, description, amount_cents, kind, category, source, recurring_rule_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [owner, account, date, description, cents, cents > 0 ? 'income' : 'expense', category, source, rule]);
    const rule = async (description, cents, dayOfMonth, category = 'Moradia') => (await mock.query(`insert into public.recurring_rules
      (user_id, account_id, description, amount_cents, kind, category, day_of_month, starts_on) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [owner, account, description, cents, cents > 0 ? 'income' : 'expense', category, dayOfMonth, `${shiftMonth(month, -8)}-01`]))[0].id;
    const budget = (back, cents) => mock.query('insert into public.monthly_budgets(user_id, month, amount_cents) values ($1, $2, $3)',
      [owner, `${shiftMonth(month, -back)}-01`, cents]);
    await setup({ enter, rule, budget, mock, account, owner });
    await check({ service: createSupabaseService(url, 'anon-ficticia'), mock });
  } finally {
    restore();
    await mock.db.close();
  }
}
