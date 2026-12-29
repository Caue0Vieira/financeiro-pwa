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
          : op === 'lt' ? row[column] < value : true);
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
});

test('reconnecting matches the same amount first, the other currency only for what is left', () => {
  const row = (id, amount_cents) => ({ external_id: id, occurred_on: '2026-12-01', description: 'STORE NEBULA', amount_cents });
  const other = (item) => ({ n1: -1000 })[item.external_id];
  // Held: one at the foreign value and one already in reais; both new ones are those.
  assert.deepEqual(skipAlreadyThere([row('n1', -5540), row('n2', -1000)], [row('a', -1000), row('b', -5540)], other), []);
  // Only one US$ 10 purchase is held: the real R$ 10,00 takes it, the converted one comes in.
  assert.deepEqual(skipAlreadyThere([row('n1', -5540), row('n2', -1000)], [row('a', -1000)], other), [row('n1', -5540)]);
});
