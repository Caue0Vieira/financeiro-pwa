import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';

// sync.ts reaches the merchant icons (src/frontend/merchants.ts); outside Vite they load as their path.
register('data:text/javascript,' + encodeURIComponent(`
  export async function load(url, context, next) {
    if (/\\.(svg|png|webp)(\\?.*)?$/.test(url)) return { format: 'module', source: 'export default ' + JSON.stringify(url), shortCircuit: true };
    return next(url, context);
  }`));
const { deleteTransactions, skipAlreadyThere, SyncError, syncItem, updateTransactions } = await import('./sync.ts');

/**
 * In-memory stand-in for the Supabase client with the unique keys that matter here. Every query
 * yields to the event loop first, so two syncs started together interleave like real requests.
 */
function memoryDb(seed = {}) {
  const tables = { accounts: [], cards: [], pluggy_items: [], pluggy_accounts: [], transactions: [], invoice_payments: [], ...seed };
  let clock = 0;
  const unique = {
    pluggy_accounts: (row) => [row.pluggy_account_id],
    transactions: (row) => row.external_id && [row.user_id, row.account_id ?? '', row.card_id ?? '', row.external_id],
  };
  const matches = (row, filters) => filters.every(([op, column, value]) =>
    op === 'eq' ? row[column] === value
      : op === 'in' ? value.includes(row[column])
        : op === 'gte' ? row[column] >= value
          : op === 'lt' ? row[column] < value
            : op === 'is' ? (row[column] ?? null) === value
              : op === 'imatch' ? new RegExp(value.replaceAll('\\m', '\\b'), 'i').test(row[column]) : true);
  const from = (table) => {
    const q = { action: 'select', filters: [], returning: false, mode: 'many', range: null };
    const run = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      const rows = tables[table] ??= [];
      let result = [];
      if (q.action === 'insert') {
        const added = (Array.isArray(q.payload) ? q.payload : [q.payload])
          .map((row) => ({ id: `${table}-${++clock}`, created_at: String(clock).padStart(6, '0'), ...row }));
        const key = unique[table];
        if (key) {
          const keys = new Set(rows.map(key).filter(Boolean).map(String));
          for (const row of added) {
            const k = key(row);
            if (k && keys.has(String(k))) return { data: null, error: { code: '23505', message: 'duplicate key' } };
            if (k) keys.add(String(k));
          }
        }
        rows.push(...added);
        result = added;
      } else if (q.action === 'upsert') {
        if (tables.failUpsert) return { data: null, error: tables.failUpsert };
        for (const row of q.payload) {
          const same = rows.find((other) => q.on.every((column) => other[column] === row[column]));
          if (same) Object.assign(same, row);
          else rows.push({ ...row });
        }
      } else {
        const hit = rows.filter((row) => matches(row, q.filters));
        if (q.action === 'update') hit.forEach((row) => Object.assign(row, q.payload));
        if (q.action === 'delete') tables[table] = rows.filter((row) => !hit.includes(row));
        result = q.range ? hit.slice(q.range[0], q.range[1] + 1) : hit;
      }
      if (q.action !== 'select' && !q.returning) return { data: null, error: null };
      if (q.mode === 'single') return result.length === 1 ? { data: result[0], error: null } : { data: null, error: { message: 'not one row' } };
      if (q.mode === 'maybe') return { data: result[0] ?? null, error: null };
      return { data: result, error: null };
    };
    const chain = {
      select() { if (q.action !== 'select') q.returning = true; return chain; },
      insert(payload) { q.action = 'insert'; q.payload = payload; return chain; },
      update(payload) { q.action = 'update'; q.payload = payload; return chain; },
      delete() { q.action = 'delete'; return chain; },
      upsert(payload, { onConflict }) { q.action = 'upsert'; q.payload = payload; q.on = onConflict.split(','); return chain; },
      eq(column, value) { q.filters.push(['eq', column, value]); return chain; },
      in(column, value) { q.filters.push(['in', column, value]); return chain; },
      gte(column, value) { q.filters.push(['gte', column, value]); return chain; },
      lt(column, value) { q.filters.push(['lt', column, value]); return chain; },
      is(column, value) { q.filters.push(['is', column, value]); return chain; },
      filter(column, op, value) { q.filters.push([op, column, value]); return chain; },
      order() { return chain; },
      limit() { return chain; },
      range(start, end) { q.range = [start, end]; return chain; },
      single() { q.mode = 'single'; return chain; },
      maybeSingle() { q.mode = 'maybe'; return chain; },
      then(resolve, reject) { return run().then(resolve, reject); },
    };
    return chain;
  };
  const calls = [];
  const rpc = async (name, args) => {
    // What settle_sync records that the next sync reads.
    if (name === 'settle_sync') {
      for (const entry of args.p_balances) {
        const link = tables.pluggy_accounts.find((row) => row.pluggy_account_id === entry.pluggy_account_id);
        if (link && entry.synced) link.synced_at = new Date().toISOString();
      }
    }
    calls.push({ name, args });
    return { data: null, error: null };
  };
  return { tables: () => tables, from, rpc, calls };
}

const user = 'user-1';
const today = new Date().toISOString().slice(0, 10);
const pluggy = (transactions) => ({
  item: async () => ({ id: 'item-1', status: 'UPDATED', connector: { id: 1, name: 'Nubank' } }),
  accounts: async () => [
    { id: 'pa-bank', type: 'BANK', name: 'Conta', balance: 100 },
    { id: 'pa-card', type: 'CREDIT', name: 'Cartão', balance: 50, creditData: { balanceCloseDate: '2026-11-03', balanceDueDate: '2026-11-10' } },
  ],
  transactions: async (accountId, { ids } = {}) => (transactions[accountId] ?? []).filter((tx) => !ids || ids.includes(tx.id)),
  investments: async () => [],
  bills: async () => [],
  connector: async () => ({ id: 1, products: [] }),
});

test('two syncs of a new connection at once create one bank account, one card and no duplicate rows', async () => {
  const db = memoryDb({ pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: null, history_synced_at: null }] });
  const bank = pluggy({
    'pa-bank': [{ id: 't1', date: today, description: 'PADARIA', amount: -12 }],
    'pa-card': [{ id: 't2', date: today, description: 'LOJA', amount: 30 }],
  });
  const results = await Promise.all([syncItem(db, bank, user, 'item-1'), syncItem(db, bank, user, 'item-1')]);
  const tables = db.tables();
  assert.equal(tables.accounts.length, 1);
  assert.equal(tables.cards.length, 1);
  assert.equal(tables.pluggy_accounts.length, 2);
  assert.equal(tables.pluggy_accounts.find((link) => link.card_id).card_id, tables.cards[0].id);
  assert.deepEqual(tables.transactions.map((row) => row.external_id).sort(), ['t1', 't2']);
  assert.equal(results[0].inserted + results[1].inserted, 2);
});

test('an update keeps the sign, the installment month and moves a charge to its new invoice', async () => {
  const db = memoryDb({
    cards: [{ id: 'card', user_id: user, closing_day: 3, due_day: 10 }],
    transactions: [
      { id: 'a', user_id: user, card_id: 'card', source: 'pluggy', external_id: 'p1', occurred_on: '2026-11-02', description: 'LOJA', amount_cents: -3000, installment_count: null, invoice_month: '2026-11-01' },
      { id: 'b', user_id: user, card_id: 'card', source: 'pluggy', external_id: 'p2', occurred_on: '2027-01-05', description: 'TV 3/12', amount_cents: -10000, installment_count: 12, invoice_month: '2027-02-01' },
      { id: 'c', user_id: user, card_id: 'card', source: 'pluggy', external_id: 'p3', occurred_on: '2026-11-02', description: 'ESTORNO', amount_cents: 500, installment_count: null, invoice_month: '2026-11-01' },
    ],
  });
  const bank = pluggy({ 'pa-card': [
    { id: 'p1', date: '2026-11-05', description: 'LOJA X', amount: 31 },
    { id: 'p2', date: '2026-11-05', description: 'TV 3/12', amount: 100 },
    { id: 'p3', date: '2026-11-02', description: 'ESTORNO', amount: 6 },
  ] });
  const changed = await updateTransactions(db, bank, user, { itemId: 'item-1', accountId: 'pa-card', transactionIds: ['p1', 'p2', 'p3'] });
  const [a, b, c] = db.tables().transactions;
  assert.equal(changed, 2);
  assert.deepEqual([a.occurred_on, a.description, a.amount_cents, a.invoice_month], ['2026-11-05', 'LOJA X', -3100, '2026-12-01']);
  assert.deepEqual([b.occurred_on, b.amount_cents, b.invoice_month], ['2027-01-05', -10000, '2027-02-01']);
  assert.equal(c.amount_cents, 600);
});

test('a deleted transaction already allocated to an invoice is kept, the others go', async () => {
  const db = memoryDb({
    transactions: [
      { id: 'pay', user_id: user, source: 'pluggy', external_id: 'p1' },
      { id: 'buy', user_id: user, source: 'pluggy', external_id: 'p2' },
      { id: 'manual', user_id: user, source: 'manual', external_id: 'p3' },
    ],
    invoice_payments: [{ id: 'ip', user_id: user, transaction_id: 'pay' }],
  });
  assert.deepEqual(await deleteTransactions(db, user, ['p1', 'p2', 'p3']), { deleted: 1, kept: 1 });
  assert.deepEqual(db.tables().transactions.map((row) => row.id), ['pay', 'manual']);
});

test('purchases in another currency are noted once, and a database without the table still imports them', async () => {
  const purchases = { 'pa-card': [
    { id: 'f1', date: today, description: 'STORE NEBULA', amount: 10, currencyCode: 'USD', amountInAccountCurrency: 55.4 },
    { id: 'f2', date: today, description: 'LOJA', amount: 30, currencyCode: 'BRL' },
    { id: 'f3', date: today, description: 'MERCADO', amount: 40, currencyCode: 'BRL', amountInAccountCurrency: 40 },
  ] };
  const db = memoryDb({ pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: null, history_synced_at: null }] });
  await syncItem(db, pluggy(purchases), user, 'item-1');
  await syncItem(db, pluggy(purchases), user, 'item-1');
  assert.deepEqual(db.tables().foreign_charges, [{ user_id: user, external_id: 'f1', occurred_on: today, currency: 'USD', amount_cents: 1000 }]);
  assert.equal(db.tables().transactions.find((row) => row.external_id === 'f1').amount_cents, -5540);

  const before = memoryDb({
    pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: null, history_synced_at: null }],
    failUpsert: { code: 'PGRST205', message: 'no table' },
  });
  assert.equal((await syncItem(before, pluggy(purchases), user, 'item-1')).inserted, 3);
});

/** The same bank seen through another Pluggy item: new item, new account ids, new transaction ids. */
const pluggyItem = (itemId, transactions) => ({
  ...pluggy(transactions),
  item: async () => ({ id: itemId, status: 'UPDATED', connector: { id: 1, name: 'Nubank' } }),
});
const tx = (id, description, amount) => ({ id, date: today, description, amount });
const link = (db, itemId) => db.tables().pluggy_items.push({ item_id: itemId, user_id: user, last_synced_at: null, history_synced_at: null });
/** What "Desconectar" leaves: the item and its links go, the account, the card and every purchase stay. */
const disconnect = (db, itemId) => {
  const tables = db.tables();
  tables.pluggy_items = tables.pluggy_items.filter((row) => row.item_id !== itemId);
  tables.pluggy_accounts = tables.pluggy_accounts.filter((row) => row.item_id !== itemId);
};

test('duplicates: counts rows per date, amount and description, so repeated purchases still come in when only some were there', () => {
  const row = (description, amount_cents = 500, occurred_on = '2026-12-01') => ({ occurred_on, amount_cents, description });
  const fresh = [row('CAFE'), row('CAFE'), row(' café  Bar '), row('CAFE', 700), row('PADARIA')];
  assert.deepEqual(skipAlreadyThere(fresh, [row('cafe')]), [row('CAFE'), row(' café  Bar '), row('CAFE', 700), row('PADARIA')], 'one CAFE was there: one is skipped, the other comes in');
  assert.deepEqual(skipAlreadyThere(fresh, [row('CAFE'), row('CAFE')]), [row(' café  Bar '), row('CAFE', 700), row('PADARIA')]);
  assert.equal(skipAlreadyThere(fresh, []).length, 5);
  assert.equal(skipAlreadyThere(fresh, [row('CAFE', 500, '2026-12-02')]).length, 5, 'another date is another purchase');
  assert.deepEqual(skipAlreadyThere([row('POSTO  SHELL 	 12')], [row('posto shell 12')]), [], 'runs of blanks and case do not make a different description');
  assert.equal(skipAlreadyThere([row('sssss')], [row('s')]).length, 1, 'a letter s is not whitespace');
});

test('a new item for a bank already imported reuses the account and the card and does not import the same purchases again', async () => {
  const db = memoryDb();
  link(db, 'item-old');
  const history = { 'pa-bank': [tx('o1', 'PADARIA', -12), tx('o2', 'CAFE', -5)], 'pa-card': [tx('o3', 'LOJA', 30)] };
  assert.equal((await syncItem(db, pluggyItem('item-old', history), user, 'item-old')).inserted, 3);
  disconnect(db, 'item-old');

  link(db, 'item-new');
  const again = { 'pa-bank': [tx('n1', 'Padaria', -12), tx('n2', 'CAFE', -5), tx('n3', 'MERCADO', -40)], 'pa-card': [tx('n4', 'LOJA', 30), tx('n5', 'POSTO', 80)] };
  const result = await syncItem(db, pluggyItem('item-new', again), user, 'item-new');
  const tables = db.tables();
  assert.equal(tables.accounts.length, 1, 'the bank account is the same');
  assert.equal(tables.cards.length, 1, 'the card is the same, not an empty twin');
  assert.equal(tables.pluggy_accounts.find((row) => row.card_id).card_id, tables.cards[0].id);
  assert.equal(result.inserted, 2, 'only MERCADO and POSTO are new');
  assert.deepEqual(tables.transactions.map((row) => row.description).sort(), ['CAFE', 'LOJA', 'MERCADO', 'PADARIA', 'POSTO']);
});

test('two identical purchases of one day come in twice when the old item only had one', async () => {
  const db = memoryDb();
  link(db, 'item-old');
  await syncItem(db, pluggyItem('item-old', { 'pa-bank': [tx('o1', 'CAFE', -5)] }), user, 'item-old');
  disconnect(db, 'item-old');
  link(db, 'item-new');
  const result = await syncItem(db, pluggyItem('item-new', { 'pa-bank': [tx('n1', 'CAFE', -5), tx('n2', 'CAFE', -5)] }), user, 'item-new');
  assert.equal(result.inserted, 1);
  assert.equal(db.tables().transactions.filter((row) => row.description === 'CAFE').length, 2);
});

test('a card still linked to a live connection is not taken over by another item', async () => {
  const db = memoryDb();
  link(db, 'item-old');
  await syncItem(db, pluggyItem('item-old', { 'pa-card': [tx('o1', 'LOJA', 30)] }), user, 'item-old');
  link(db, 'item-new');
  const other = { ...pluggyItem('item-new', { 'pa-card': [tx('n1', 'LOJA', 30)] }), accounts: async () => [
    { id: 'pb-card', type: 'CREDIT', name: 'Cartão', balance: 50, creditData: { balanceCloseDate: '2026-11-03', balanceDueDate: '2026-11-10' } },
  ] };
  other.transactions = async () => [tx('n1', 'LOJA', 30)];
  await syncItem(db, other, user, 'item-new');
  assert.equal(db.tables().cards.length, 2, 'the old item is still connected: its card stays its own');
});

test('re-running the first sync of an item after a partial import does not drop its own rows', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  const bank = pluggyItem('item-1', { 'pa-bank': [tx('t1', 'CAFE', -5), tx('t2', 'CAFE', -5)] });
  await syncItem(db, bank, user, 'item-1');
  // A failed run: the second purchase never got saved and the item was not marked as fully imported.
  db.tables().transactions = db.tables().transactions.filter((row) => row.external_id !== 't2');
  db.tables().pluggy_items[0].history_synced_at = null;
  const result = await syncItem(db, bank, user, 'item-1');
  assert.equal(result.inserted, 1, 'the missing CAFE comes back: the row already saved from this item is not counted against it');
  assert.equal(db.tables().transactions.length, 2);
});

/** A db whose update of the connection's sync status fails, like a database that goes away right after the import. */
const failingStatusUpdate = (db) => ({
  ...db,
  from(table) {
    const chain = db.from(table);
    if (table !== 'pluggy_items') return chain;
    const update = chain.update;
    chain.update = (payload) => {
      const next = update(payload);
      if ('last_synced_at' in payload) next.then = (resolve) => resolve({ data: null, error: { message: 'connection reset' } });
      return next;
    };
    return chain;
  },
});

test('a failure reading the investments keeps the connection and the import, marks the connection and says so', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  const bank = { ...pluggyItem('item-1', { 'pa-bank': [tx('t1', 'PADARIA', -12)] }), investments: async () => { throw new Error('boom na leitura'); } };
  const result = await syncItem(db, bank, user, 'item-1');
  assert.equal(result.inserted, 1, 'the transactions came in');
  assert.equal(result.investments.status, 'error');
  assert.match(result.warning, /Lançamentos importados, mas falhou ao ler os investimentos: boom na leitura/);
  const row = db.tables().pluggy_items.find((item) => item.item_id === 'item-1');
  assert.equal(row.investments_status, 'error', 'the connection records the error state it already had');
  assert.ok(row.last_synced_at && row.history_synced_at, 'the connection is saved as synced');
});

test('an investment held back so it does not count twice is said in the warning', async () => {
  const db = memoryDb({ investments: [{ id: 'old', user_id: user, pluggy_item_id: 'item-1', external_id: 'inv-old', source: 'pluggy', name: 'CDB Fictício', matures_on: null,
    institution: 'Banco Fictício', value_cents: 100_000, as_of: '2026-12-18', closed: false, bank_silent_since: null }] });
  link(db, 'item-1');
  const again = { id: 'inv-new', name: 'CDB Fictício', type: 'FIXED_INCOME', balance: 1_000, amount: 1_000 };
  const bank = { ...pluggyItem('item-1', {}), investments: async () => [again], investmentTransactions: async () => [] };
  bank.item = async () => ({ id: 'item-1', status: 'UPDATING', connector: { id: 1, name: 'Banco Fictício' } });
  const result = await syncItem(db, bank, user, 'item-1');
  assert.equal(result.investments.held, 1);
  assert.match(result.warning, /1 investimento ficou fora da soma para não contar em dobro/);
  assert.deepEqual(db.tables().investments.map((row) => [row.external_id, row.value_cents]), [['inv-old', 100_000]]);
});

test('a failure saving the status after the import does not fail the sync: the transactions stay and a warning says what happened', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  const result = await syncItem(failingStatusUpdate(db), pluggyItem('item-1', { 'pa-bank': [tx('t1', 'PADARIA', -12)] }), user, 'item-1');
  assert.equal(result.inserted, 1);
  assert.match(result.warning, /Lançamentos importados, mas falhou ao gravar o status da conexão: connection reset/);
  assert.equal(db.tables().transactions.length, 1);
});

test('a failure in a step stops the sync and names the step', async () => {
  const noAccounts = { ...pluggyItem('item-1', {}), accounts: async () => { throw new Error('Pluggy respondeu 503 em /accounts.'); } };
  let db = memoryDb();
  link(db, 'item-1');
  await assert.rejects(syncItem(db, noAccounts, user, 'item-1'), (error) => {
    assert.ok(error instanceof SyncError);
    assert.equal(error.message, 'Falhou ao ler a conexão e as contas na Pluggy: Pluggy respondeu 503 em /accounts.');
    return true;
  });
  db = memoryDb();
  link(db, 'item-1');
  const badTransactions = { ...pluggyItem('item-1', {}), transactions: async () => { throw new Error('Pluggy respondeu 500 em /transactions.'); } };
  await assert.rejects(syncItem(db, badTransactions, user, 'item-1'), /Falhou ao importar os lançamentos de Conta: Pluggy respondeu 500 em \/transactions\./);
  assert.ok(db.tables().pluggy_items.some((item) => item.item_id === 'item-1'), 'the connection row is still there');
});

test('a database failure while reading the connection is not blamed on Pluggy', async () => {
  const db = memoryDb(); // no row for the item: the read of its sync state fails
  await assert.rejects(syncItem(db, pluggyItem('item-1', {}), user, 'item-1'), (error) => {
    assert.ok(error instanceof SyncError);
    assert.match(error.message, /^Falhou ao ler os dados da conexão no banco: /);
    assert.doesNotMatch(error.message, /na Pluggy/);
    return true;
  });
});

const dayAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
/** An Open Finance card: two invoices, one old purchase in the older one. */
const openFinance = (history) => ({
  ...pluggy(history),
  item: async () => ({ id: 'item-1', status: 'UPDATED', executionStatus: 'PARTIAL_SUCCESS', lastUpdatedAt: '2026-12-28T10:00:00.000Z',
    statusDetail: { creditCards: { isUpdated: false }, accounts: { isUpdated: true } }, connector: { id: 1, name: 'Nubank' } }),
  accounts: async () => [{ id: 'pa-card', type: 'CREDIT', name: 'Cartão', balance: 50 }],
  transactions: async (accountId, { dateFrom } = {}) => (history[accountId] ?? []).filter((row) => !dateFrom || row.date >= dateFrom),
  bills: async () => [
    { id: 'b-old', dueDate: '2026-06-05T00:00:00.000Z', totalAmount: 10, billClosingDate: null },
    { id: 'b-new', dueDate: '2027-01-05T00:00:00.000Z', totalAmount: 20, billClosingDate: '2026-12-28T00:00:00.000Z' },
  ],
});
const bought = (id, days, billId) => ({ id, date: dayAgo(days), description: `LOJA ${id}`, amount: 10, creditCardMetadata: { billId } });

test('invoices from the bank: a year is read once to place old purchases, only new rows are inserted', async () => {
  const db = memoryDb({ pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: new Date().toISOString(), history_synced_at: today }] });
  const bank = openFinance({ 'pa-card': [bought('old', 200, 'b-old'), bought('new', 1, 'b-new')] });
  const result = await syncItem(db, bank, user, 'item-1');
  assert.equal(result.inserted, 1, 'the old purchase is only used to link its invoice');
  const [settle] = db.calls;
  assert.equal(settle.name, 'settle_sync');
  assert.equal(db.calls.length, 1, 'balances, card cycles and matches go in one request');
  const unsaid = { minimum: null, charges: null, paid: null };
  assert.deepEqual(settle.args.p_cycles[0].p_bills, [
    { id: 'b-old', due: '2026-06-05', closing: null, total: 1000, ...unsaid, purchases: ['old'] },
    { id: 'b-new', due: '2027-01-05', closing: '2026-12-28', total: 2000, ...unsaid, purchases: ['new'] },
  ]);
  const item = db.tables().pluggy_items[0];
  assert.deepEqual([item.bank_updated_at, item.execution_status, item.stale_products], ['2026-12-28T10:00:00.000Z', 'PARTIAL_SUCCESS', ['creditCards']]);
});

test('parts the bank did not send date the connection by their own last data, not by the date Pluggy gives it', async () => {
  const dated = async (statusDetail, lastUpdatedAt = '2026-12-29T09:00:00.000Z') => {
    const db = memoryDb({ pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: new Date().toISOString(), history_synced_at: today }] });
    const bank = openFinance({ 'pa-card': [] });
    const item = await bank.item();
    await syncItem(db, { ...bank, item: async () => ({ ...item, lastUpdatedAt, statusDetail }) }, user, 'item-1');
    return db.tables().pluggy_items[0].bank_updated_at;
  };
  const old = (at) => ({ isUpdated: false, lastUpdatedAt: at });
  assert.equal(await dated({ accounts: old('2026-12-26T10:00:00.000Z'), transactions: old('2026-12-25T03:21:00.000Z') }), '2026-12-25T03:21:00.000Z');
  // What did come, investments (dated one by one) and a part without a date change nothing.
  assert.equal(await dated({ accounts: { isUpdated: true, lastUpdatedAt: '2026-12-01T00:00:00.000Z' }, investments: old('2026-12-01T00:00:00.000Z'), creditCards: { isUpdated: false } }), '2026-12-29T09:00:00.000Z');
  assert.equal(await dated({ accounts: old('2026-12-25T03:21:00.000Z') }, null), '2026-12-25T03:21:00.000Z');
  assert.equal(await dated(null, null), null);
});

test('a new bill makes the sync read that cycle again; bank charges already imported are sent to be marked', async () => {
  const db = memoryDb({
    pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: new Date().toISOString(), history_synced_at: today }],
    cards: [{ id: 'card-1', user_id: user, name: 'Cartão', bills_read_at: today, last_bill_due_on: '2026-06-05' }],
    pluggy_accounts: [{ pluggy_account_id: 'pa-card', user_id: user, item_id: 'item-1', card_id: 'card-1', account_id: null }],
  });
  const history = { 'pa-card': [
    { ...bought('tarifa', 2), operationType: 'TARIFA', description: 'ANUIDADE' },
    bought('inicio-do-ciclo', 30, 'b-new'),
  ] };
  const asked = [];
  const bank = openFinance(history);
  const read = bank.transactions;
  bank.transactions = async (accountId, options = {}) => { asked.push(options.dateFrom); return read(accountId, options); };
  await syncItem(db, bank, user, 'item-1');
  // b-new closed on 28/12: the read starts 40 days before it.
  assert.deepEqual(asked, ['2026-11-18']);
  const [settle] = db.calls;
  assert.deepEqual(settle.args.p_fees, [{ external_id: 'tarifa', kind: 'fee' }]);
  assert.deepEqual(settle.args.p_cycles[0].p_bills.at(-1).purchases, ['inicio-do-ciclo']);

  // Nothing new the next time: the usual window.
  db.tables().cards[0].last_bill_due_on = '2027-01-05';
  asked.length = 0;
  await syncItem(db, bank, user, 'item-1');
  assert.ok(asked[0] > '2026-12-01', asked[0]);
});

test('without invoices (or when the bank refuses them) the card still gets its closing day worked out', async () => {
  const db = memoryDb({ pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: null, history_synced_at: null }] });
  const bank = { ...pluggy({ 'pa-card': [tx('t1', 'LOJA', 30)] }), bills: async () => { throw new Error('400'); } };
  await syncItem(db, bank, user, 'item-1');
  const [cycle] = db.calls[0].args.p_cycles;
  assert.deepEqual([cycle.p_bills, cycle.p_bank_closing, cycle.p_bank_due], [[], 3, 10]);
  assert.equal(db.tables().cards[0].closing_day_source, 'bank');
});

test('a bank payment marked as invoice payment is not an expense, and one imported as expense is corrected', async () => {
  const db = memoryDb({ pluggy_items: [{ item_id: 'item-1', user_id: user, last_synced_at: null, history_synced_at: null }] });
  const paid = { id: 'p1', date: today, description: 'PIX ENVIADO NU', amount: -100 };
  await syncItem(db, pluggy({ 'pa-bank': [paid] }), user, 'item-1');
  assert.equal(db.tables().transactions[0].kind, 'expense');
  await syncItem(db, pluggy({ 'pa-bank': [{ ...paid, operationType: 'PAGAMENTO_FATURA' }] }), user, 'item-1');
  assert.deepEqual([db.tables().transactions[0].kind, db.tables().transactions[0].category], ['card_payment', 'Cartão']);
  assert.deepEqual(db.tables().data_fixes.map((fix) => [fix.fix, fix.old.kind]), [['card_payment', 'expense']]);
});

test('an update does not move a purchase whose month came from the invoice or from the user', async () => {
  const db = memoryDb({
    cards: [{ id: 'card', user_id: user, closing_day: 3, due_day: 10 }],
    transactions: [{ id: 'a', user_id: user, card_id: 'card', source: 'pluggy', external_id: 'p1', occurred_on: '2026-11-02', description: 'LOJA', amount_cents: -3000, installment_count: null, invoice_month: '2026-11-01', invoice_month_source: 'bill' }],
  });
  await updateTransactions(db, pluggy({ 'pa-card': [{ id: 'p1', date: '2026-11-05', description: 'LOJA', amount: 30 }] }), user, { itemId: 'item-1', accountId: 'pa-card', transactionIds: ['p1'] });
  assert.deepEqual([db.tables().transactions[0].occurred_on, db.tables().transactions[0].invoice_month], ['2026-11-05', '2026-11-01']);
});

test('the webhook update of a purchase in another currency keeps the amount of the account currency', async () => {
  const tx = { id: 'f1', date: today, description: 'STORE NEBULA', amount: 10, currencyCode: 'USD', amountInAccountCurrency: 55.4 };
  const db = memoryDb({ transactions: [{ id: 't1', user_id: user, external_id: 'f1', source: 'pluggy', card_id: null, occurred_on: today, description: 'STORE NEBULA', amount_cents: -5540, status: 'confirmed' }] });
  const event = { itemId: 'item-1', accountId: 'pa-card', transactionIds: ['f1'] };
  assert.equal(await updateTransactions(db, { transactions: async () => [tx] }, user, event), 0);
  assert.equal(db.tables().transactions[0].amount_cents, -5540);
  await updateTransactions(db, { transactions: async () => [{ ...tx, amountInAccountCurrency: 56.1 }] }, user, event);
  assert.equal(db.tables().transactions[0].amount_cents, -5610);
});

test('reconnecting does not bring again a purchase kept with the amount of the other currency', async () => {
  const db = memoryDb();
  link(db, 'item-old');
  // As it was imported before: only the amount in the other currency.
  await syncItem(db, pluggyItem('item-old', { 'pa-card': [tx('o1', 'STORE NEBULA', 10)] }), user, 'item-old');
  disconnect(db, 'item-old');

  link(db, 'item-new');
  const converted = (id, description, amount, inReais) => ({ ...tx(id, description, amount), currencyCode: 'USD', amountInAccountCurrency: inReais });
  const again = { 'pa-card': [converted('n1', 'STORE NEBULA', 10, 55.4), converted('n2', 'STORE NEBULA', 12, 66.48)] };
  const result = await syncItem(db, pluggyItem('item-new', again), user, 'item-new');
  assert.equal(result.inserted, 1, 'only the other purchase is new');
  assert.deepEqual(db.tables().transactions.map((row) => row.amount_cents).sort((a, b) => a - b), [-6648, -1000]);
  // The protection holds on every later read, not only on the first one.
  for (let reading = 2; reading <= 3; reading++) {
    assert.equal((await syncItem(db, pluggyItem('item-new', again), user, 'item-new')).inserted, 0, `read ${reading}`);
    assert.equal(db.tables().transactions.length, 2, `read ${reading}`);
  }
});

for (const [name, first, later] of [
  ['another rate', 55.4, 56.1], ['a cent of difference', 55.4, 55.41], ['no converted amount any more', 55.4, undefined],
]) {
  test(`reconnecting does not repeat a purchase in another currency that comes back with ${name}`, async () => {
    const abroad = (id, inReais) => ({ ...tx(id, 'STORE NEBULA', 10), currencyCode: 'USD', ...(inReais && { amountInAccountCurrency: inReais }) });
    const db = memoryDb();
    link(db, 'item-old');
    await syncItem(db, pluggyItem('item-old', { 'pa-card': [abroad('o1', first)] }), user, 'item-old');
    disconnect(db, 'item-old');
    link(db, 'item-new');
    // Two now: one is the purchase already there, the other is new.
    const again = pluggyItem('item-new', { 'pa-card': [abroad('n1', later), abroad('n2', later)] });
    assert.equal((await syncItem(db, again, user, 'item-new')).inserted, 1);
    for (let reading = 2; reading <= 3; reading++) assert.equal((await syncItem(db, again, user, 'item-new')).inserted, 0, `read ${reading}`);
    assert.equal(db.tables().transactions.length, 2);
    assert.equal(db.tables().transactions.find((row) => row.external_id === 'o1').amount_cents, -5540, 'what was there stays as it was');
  });
}

test('reconnecting matches the same amount first, the other currency only for what is left', () => {
  const row = (id, amount_cents) => ({ external_id: id, occurred_on: '2026-12-01', description: 'STORE NEBULA', amount_cents });
  const other = (item) => ({ n1: -1000 })[item.external_id];
  // Held: one at the foreign value and one already in reais; both new ones are those.
  assert.deepEqual(skipAlreadyThere([row('n1', -5540), row('n2', -1000)], [row('a', -1000), row('b', -5540)], new Set(), other), []);
  // Only one US$ 10 purchase is held: the real R$ 10,00 takes it, the converted one comes in.
  assert.deepEqual(skipAlreadyThere([row('n1', -5540), row('n2', -1000)], [row('a', -1000)], new Set(), other), [row('n1', -5540)]);
});

const daysBack = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const on = (days, id, description, amount, extra = {}) => ({ id, date: daysBack(days), description, amount, ...extra });
const rowsOf = (db) => db.tables().transactions.map((row) => `${row.occurred_on} ${row.description} ${row.amount_cents}`).sort();
const read = (db, itemId, transactions) => syncItem(db, pluggyItem(itemId, transactions), user, itemId);
/** A bank imported by one item, disconnected, and connected again as a new item. */
async function reconnected(history) {
  const db = memoryDb();
  link(db, 'item-old');
  await read(db, 'item-old', history);
  disconnect(db, 'item-old');
  link(db, 'item-new');
  return db;
}
const oldHistory = () => ({ 'pa-bank': [on(2, 'o1', 'PADARIA', -12), on(1, 'o2', 'CAFE', -5)], 'pa-card': [on(2, 'o3', 'LOJA', 30)] });
const newHistory = () => ({ 'pa-bank': [on(2, 'n1', 'Padaria', -12), on(1, 'n2', 'CAFE', -5)], 'pa-card': [on(2, 'n3', 'LOJA', 30)] });

test('a reconnected bank does not bring the same entries again on any later read', async () => {
  const db = await reconnected(oldHistory());
  const before = rowsOf(db);
  for (let reading = 1; reading <= 3; reading++) {
    assert.equal((await read(db, 'item-new', newHistory())).inserted, 0, `read ${reading}`);
    assert.deepEqual(rowsOf(db), before, `read ${reading}`);
  }
});

test('a first read already made by the previous version is protected on the next one', async () => {
  const db = await reconnected(oldHistory());
  // What that version left: the item marked as read, the old rows only, nothing stored under the new ids.
  Object.assign(db.tables().pluggy_items.find((row) => row.item_id === 'item-new'),
    { last_synced_at: new Date().toISOString(), history_synced_at: new Date().toISOString() });
  const before = rowsOf(db);
  assert.equal((await read(db, 'item-new', newHistory())).inserted, 0);
  assert.deepEqual(rowsOf(db), before);
});

test('after a reconnection, two real identical purchases of one day are still two', async () => {
  const db = await reconnected({ 'pa-bank': [on(1, 'o1', 'CAFE', -5)] });
  await read(db, 'item-new', { 'pa-bank': [on(1, 'n1', 'CAFE', -5)] });
  const both = { 'pa-bank': [on(1, 'n1', 'CAFE', -5), on(1, 'n2', 'CAFE', -5)] };
  assert.equal((await read(db, 'item-new', both)).inserted, 1, 'the second coffee arrives later');
  assert.equal((await read(db, 'item-new', both)).inserted, 0);
  assert.equal(db.tables().transactions.length, 2);

  const pair = await reconnected({ 'pa-bank': [on(1, 'o1', 'CAFE', -5), on(1, 'o2', 'CAFE', -5)] });
  for (let reading = 1; reading <= 3; reading++) assert.equal((await read(pair, 'item-new', both)).inserted, 0, `read ${reading}`);
  assert.equal(pair.tables().transactions.length, 2);
});

test('a new purchase equal to an old one on another day comes in', async () => {
  const db = await reconnected({ 'pa-bank': [on(3, 'o1', 'CAFE', -5)] });
  await read(db, 'item-new', { 'pa-bank': [on(3, 'n1', 'CAFE', -5)] });
  assert.equal((await read(db, 'item-new', { 'pa-bank': [on(3, 'n1', 'CAFE', -5), on(1, 'n2', 'CAFE', -5)] })).inserted, 1);
  assert.equal(db.tables().transactions.length, 2);
});

test('a pending card purchase that is posted under another id stays one purchase', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  await read(db, 'item-1', { 'pa-card': [on(1, 'p1', 'LOJA', 30, { status: 'PENDING' })] });
  const posted = { 'pa-card': [on(1, 'q1', 'LOJA', 30, { status: 'POSTED' })] };
  assert.equal((await read(db, 'item-1', posted)).inserted, 0);
  assert.equal((await read(db, 'item-1', posted)).inserted, 0);
  assert.equal(db.tables().transactions.length, 1);
});

test('card installments are not brought again after a reconnection', async () => {
  const parts = (prefix) => ({ 'pa-card': [1, 2, 3].map((n) => on(2, `${prefix}${n}`, 'TV', 100,
    { creditCardMetadata: { installmentNumber: n, totalInstallments: 3 } })) });
  const db = await reconnected(parts('o'));
  const before = rowsOf(db);
  assert.equal(new Set(db.tables().transactions.map((row) => row.occurred_on)).size, 3, 'one per month');
  for (let reading = 1; reading <= 3; reading++) assert.equal((await read(db, 'item-new', parts('n'))).inserted, 0, `read ${reading}`);
  assert.deepEqual(rowsOf(db), before);
});

test('two bank accounts of one connection feeding the same app account do not hide each other', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  const bank = (transactions) => ({ ...pluggyItem('item-1', transactions), accounts: async () => [
    { id: 'pa-bank', type: 'BANK', name: 'Conta', balance: 100 },
    { id: 'pa-savings', type: 'BANK', name: 'Poupança', balance: 100 },
  ] });
  await syncItem(db, bank({ 'pa-savings': [on(1, 's1', 'TARIFA', -5)] }), user, 'item-1');
  const result = await syncItem(db, bank({ 'pa-bank': [on(1, 'c1', 'TARIFA', -5)], 'pa-savings': [on(1, 's1', 'TARIFA', -5)] }), user, 'item-1');
  assert.equal(result.inserted, 1);
  assert.equal(db.tables().transactions.length, 2);
});

test('a typed entry only holds back a bank entry on the first read', async () => {
  const db = memoryDb({ accounts: [{ id: 'bank', user_id: user, name: 'Nubank', created_at: '0' }],
    transactions: [{ id: 'typed', user_id: user, account_id: 'bank', source: 'manual', external_id: null, occurred_on: daysBack(1), description: 'CAFE', amount_cents: -500 }] });
  link(db, 'item-1');
  assert.equal((await read(db, 'item-1', { 'pa-bank': [] })).inserted, 0);
  assert.equal((await read(db, 'item-1', { 'pa-bank': [on(1, 't1', 'CAFE', -5)] })).inserted, 1);
});

test('another connection still linked to the same account does not hide new purchases', async () => {
  const db = memoryDb();
  const connect = (itemId, createdAt) => db.tables().pluggy_items.push(
    { item_id: itemId, user_id: user, last_synced_at: null, history_synced_at: null, created_at: createdAt });
  const only = (itemId, id, transactions) => ({ ...pluggyItem(itemId, { [id]: transactions }),
    accounts: async () => [{ id, type: 'BANK', name: id, balance: 100 }] });
  connect('item-a', '0');
  connect('item-b', '0');
  await syncItem(db, only('item-a', 'pa-a', []), user, 'item-a');
  await syncItem(db, only('item-b', 'pa-b', []), user, 'item-b');
  assert.equal((await syncItem(db, only('item-a', 'pa-a', [on(1, 'a1', 'TARIFA', -5)]), user, 'item-a')).inserted, 1);
  assert.equal((await syncItem(db, only('item-b', 'pa-b', [on(1, 'b1', 'TARIFA', -5)]), user, 'item-b')).inserted, 1);
  assert.equal(db.tables().transactions.length, 2);
});

test('a reconnection that left the old connection linked still holds back the old history', async () => {
  const db = memoryDb();
  link(db, 'item-old');
  await read(db, 'item-old', oldHistory());
  link(db, 'item-new');
  db.tables().pluggy_items.find((row) => row.item_id === 'item-new').created_at = '999999';
  const bankOnly = (itemId, transactions) => ({ ...pluggyItem(itemId, transactions),
    accounts: async () => [{ id: 'pa-bank-2', type: 'BANK', name: 'Conta', balance: 100 }] });
  const again = bankOnly('item-new', { 'pa-bank-2': newHistory()['pa-bank'] });
  for (let reading = 1; reading <= 3; reading++) assert.equal((await syncItem(db, again, user, 'item-new')).inserted, 0, `read ${reading}`);
});

test('the protection costs no request: one read per account and no query beyond a read with nothing new', async () => {
  const calls = async (history, next) => {
    const db = await reconnected(history);
    await read(db, 'item-new', history);
    const count = { db: 0, pluggy: 0 };
    const bank = pluggyItem('item-new', next);
    const list = bank.transactions;
    bank.transactions = (...args) => { count.pluggy++; return list(...args); };
    const result = await syncItem({ ...db, from: (table) => { count.db++; return db.from(table); } }, bank, user, 'item-new');
    assert.equal(result.inserted, 0);
    return count;
  };
  const nothingNew = await calls(oldHistory(), oldHistory());
  assert.equal(nothingNew.pluggy, 2);
  assert.deepEqual(await calls(oldHistory(), newHistory()), nothingNew, 'entries held back under new ids');
});

// Uma execução do Worker tem um número limitado de chamadas: a conta que não cabe fica para a seguinte.
/** Só as contas do banco, cada leitura gastando do orçamento; `asked` guarda quem foi pedido e desde quando. */
function metered(itemId, transactions, left) {
  const bank = pluggyItem(itemId, transactions);
  const list = bank.transactions;
  const budget = { left, refused: false, hold() {} };
  const asked = [];
  bank.accounts = async () => [
    { id: 'pa-bank', type: 'BANK', name: 'Conta', balance: 100 },
    { id: 'pa-savings', type: 'BANK', name: 'Poupança', balance: 100 },
  ];
  bank.transactions = async (accountId, options) => {
    if (budget.left < 1) { budget.refused = true; throw new Error('sem chamadas'); }
    budget.left--;
    asked.push({ accountId, from: options?.dateFrom });
    return list(accountId, options);
  };
  return { bank, budget, asked };
}
/** Uma execução em que só a primeira conta é lida: depois dela não sobra o bastante para a segunda. */
async function partialRead(db, itemId, transactions, left = 3) {
  const { bank, budget, asked } = metered(itemId, transactions, left);
  return { ...await syncItem(db, bank, user, itemId, { budget }), asked };
}
const twoAccounts = (prefix) => ({ 'pa-bank': [on(2, `${prefix}1`, 'PADARIA', -12)], 'pa-savings': [on(1, `${prefix}2`, 'TARIFA', -5)] });
async function reconnectedTwoAccounts() {
  const db = memoryDb();
  link(db, 'item-old');
  await syncItem(db, metered('item-old', twoAccounts('o'), 99).bank, user, 'item-old');
  disconnect(db, 'item-old');
  link(db, 'item-new');
  return db;
}

test('a run that reads only one of two sibling accounts still brings nothing twice after a reconnection', async () => {
  const db = await reconnectedTwoAccounts();
  const before = rowsOf(db);
  const first = await partialRead(db, 'item-new', twoAccounts('n'));
  assert.equal(first.partial, true);
  assert.equal(first.inserted, 0);
  assert.deepEqual(rowsOf(db), before);
  const second = await partialRead(db, 'item-new', twoAccounts('n'), 99);
  assert.equal(second.partial, undefined);
  assert.equal(second.inserted, 0);
  assert.deepEqual(rowsOf(db), before);
});

test('when the sibling does not fit in the run, the account waits instead of guessing', async () => {
  const db = await reconnectedTwoAccounts();
  const before = rowsOf(db);
  const { bank, budget } = metered('item-new', twoAccounts('n'), 3);
  const list = bank.transactions;
  // A primeira leitura gasta o que havia: a da conta irmã é recusada.
  bank.transactions = async (accountId, options) => {
    const rows = await list(accountId, options);
    budget.left = 0;
    return rows;
  };
  const result = await syncItem(db, bank, user, 'item-new', { budget });
  assert.deepEqual([result.partial, result.inserted], [true, 0]);
  assert.deepEqual(rowsOf(db), before);
  assert.equal(db.tables().pluggy_accounts.filter((row) => row.item_id === 'item-new' && row.synced_at).length, 0, 'none counts as read');
});

test('an entry equal to one of the sibling account, read in an earlier run, is still a second entry', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  const coffee = (id) => [on(1, id, 'CAFE', -5)];
  const first = await partialRead(db, 'item-1', { 'pa-bank': coffee('c1'), 'pa-savings': coffee('s1') });
  assert.deepEqual([first.inserted, first.partial], [1, true]);
  const second = await partialRead(db, 'item-1', { 'pa-bank': coffee('c1'), 'pa-savings': coffee('s1') }, 99);
  assert.equal(second.inserted, 1);
  assert.equal(db.tables().transactions.length, 2);
});

test('the sibling account is only asked first when a new entry looks like one already there', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  const history = twoAccounts('a');
  await syncItem(db, metered('item-1', history, 99).bank, user, 'item-1');
  // Só a conta corrente tem novidade, e nada parecido com o que já está: a poupança é lida uma vez, na vez dela.
  const news = { ...history, 'pa-bank': [...history['pa-bank'], on(0, 'a3', 'LIVRARIA', -40)] };
  const calm = await partialRead(db, 'item-1', news, 99);
  assert.equal(calm.inserted, 1);
  assert.deepEqual(calm.asked.map((call) => call.accountId).sort(), ['pa-bank', 'pa-savings']);
});

test('after a reconnection, what is really new still comes in: next day, a third equal one, a second refund', async () => {
  const history = (prefix) => ({ 'pa-bank': [on(1, `${prefix}1`, 'CAFE', -5), on(1, `${prefix}2`, 'CAFE', -5)],
    'pa-card': [on(2, `${prefix}3`, 'ESTORNO LOJA', -30)] });
  const db = await reconnected(history('o'));
  assert.equal((await read(db, 'item-new', history('n'))).inserted, 0);
  const more = history('n');
  more['pa-bank'].push(on(0, 'x1', 'CAFE', -5), on(1, 'x2', 'CAFE', -5));
  more['pa-card'].push(on(2, 'x3', 'ESTORNO LOJA', -30));
  assert.equal((await read(db, 'item-new', more)).inserted, 3);
  assert.equal((await read(db, 'item-new', more)).inserted, 0);
});

test('two syncs at once after a reconnection bring the new entries once', async () => {
  for (let round = 0; round < 10; round++) {
    const db = await reconnected(oldHistory());
    const next = newHistory();
    next['pa-bank'].push(on(0, 'z1', 'NOVA', -9), on(1, 'z2', 'CAFE', -5));
    const before = db.tables().transactions.length;
    const [a, b] = await Promise.all([read(db, 'item-new', next), read(db, 'item-new', next)]);
    assert.deepEqual([a.inserted + b.inserted, db.tables().transactions.length], [2, before + 2]);
  }
});

test('what was stored before the connection was registered never asks the sibling account first', async () => {
  const db = await reconnectedTwoAccounts();
  db.tables().pluggy_items.find((row) => row.item_id === 'item-new').created_at = '999999';
  const before = rowsOf(db);
  // Uma chamada de sobra além da mínima: se a irmã fosse pedida na vez desta conta, ela apareceria aqui.
  const first = await partialRead(db, 'item-new', twoAccounts('n'));
  assert.deepEqual(first.asked.map((call) => call.accountId), ['pa-bank']);
  assert.deepEqual([first.partial, first.inserted], [true, 0]);
  assert.deepEqual(rowsOf(db), before);
});

/** Duas contas do banco que caem na mesma conta do app. */
const both = (itemId, transactions) => ({ ...pluggyItem(itemId, transactions), accounts: async () => [
  { id: 'pa-bank', type: 'BANK', name: 'Conta', balance: 100 },
  { id: 'pa-savings', type: 'BANK', name: 'Poupança', balance: 100 },
] });
const readBoth = async (db, itemId, transactions) => (await syncItem(db, both(itemId, transactions), user, itemId)).inserted;

test('on the first read, an identical entry in each sibling account is two entries', async () => {
  const db = memoryDb();
  link(db, 'item-1');
  const history = {
    'pa-bank': [on(2, 'c1', 'MERCADO', -40), on(1, 'c2', 'TARIFA', -5)],
    'pa-savings': [on(3, 's1', 'RENDA', 2), on(1, 's2', 'TARIFA', -5)],
  };
  assert.equal(await readBoth(db, 'item-1', history), 4);
  assert.equal(await readBoth(db, 'item-1', history), 0);
  assert.equal(db.tables().transactions.length, 4);
});

/** Banco com uma compra antiga, desligado e ligado de novo com corrente e poupança na mesma conta. */
async function oneOldTwoAccounts() {
  const db = memoryDb();
  link(db, 'item-old');
  await readBoth(db, 'item-old', { 'pa-bank': [on(1, 'o1', 'TARIFA', -5)] });
  disconnect(db, 'item-old');
  link(db, 'item-new');
  db.tables().pluggy_items.find((row) => row.item_id === 'item-new').created_at = '999999';
  return db;
}
/** O lançamento antigo volta com id novo e a outra conta traz um novo, idêntico. */
const oldAgainAndNew = { 'pa-bank': [on(1, 'n1', 'TARIFA', -5)], 'pa-savings': [on(1, 's1', 'TARIFA', -5)] };

test('after a reconnection, one old entry holds back only one entry of the sibling accounts', async () => {
  const db = await oneOldTwoAccounts();
  for (let reading = 1; reading <= 3; reading++) {
    assert.equal(await readBoth(db, 'item-new', oldAgainAndNew), reading === 1 ? 1 : 0, `read ${reading}`);
    assert.equal(db.tables().transactions.length, 2, `read ${reading}`);
  }
});

test('one old entry holds back only one, also when the accounts change order between reads', async () => {
  const db = await oneOldTwoAccounts();
  assert.equal(await readBoth(db, 'item-new', oldAgainAndNew), 1);
  for (const [first, second] of [['pa-bank', 'pa-savings'], ['pa-savings', 'pa-bank']]) {
    const links = db.tables().pluggy_accounts;
    links.find((row) => row.pluggy_account_id === first).synced_at = '2026-01-01T00:00:00.000Z';
    links.find((row) => row.pluggy_account_id === second).synced_at = '2026-01-02T00:00:00.000Z';
    db.tables().pluggy_items.find((row) => row.item_id === 'item-new').last_synced_at = new Date().toISOString();
    assert.equal(await readBoth(db, 'item-new', oldAgainAndNew), 0, `${first} first`);
    assert.equal(db.tables().transactions.length, 2, `${first} first`);
  }
});

test('two old entries hold back the two that come back, one in each sibling account', async () => {
  const db = memoryDb();
  link(db, 'item-old');
  assert.equal(await readBoth(db, 'item-old', { 'pa-bank': [on(1, 'o1', 'TARIFA', -5)], 'pa-savings': [on(1, 'o2', 'TARIFA', -5)] }), 2);
  disconnect(db, 'item-old');
  link(db, 'item-new');
  assert.equal(await readBoth(db, 'item-new', oldAgainAndNew), 0);
  assert.equal(db.tables().transactions.length, 2);
});

test('a partial run followed by a whole one still ends with the old entry and the new one', async () => {
  const db = await oneOldTwoAccounts();
  const { bank, budget } = metered('item-new', oldAgainAndNew, 3);
  const cut = await syncItem(db, bank, user, 'item-new', { budget });
  assert.deepEqual([cut.partial, cut.inserted], [true, 0]);
  const rest = metered('item-new', oldAgainAndNew, 99);
  assert.equal((await syncItem(db, rest.bank, user, 'item-new', { budget: rest.budget })).inserted, 1);
  assert.equal(db.tables().transactions.length, 2);
});
