import assert from 'node:assert/strict';
import { test } from 'node:test';
import { billsDiagnostic, chunks } from './billsDiagnostic.ts';

const secret = ['PADARIA DO JOAO', '1234.56', '123456', 'Fulano', 'dono@example.com'];

/** `fails(rows)` makes that insert fail, as the database would. */
function fakeDb(written, fails = () => false, items = ['item']) {
  const query = (table) => {
    const q = {
      select: () => q, eq: () => q, order: () => q,
      limit: async () => ({ data: items.map((id) => ({ item_id: id, own_app: true })), error: null }),
      insert: async (rows) => {
        const list = [rows].flat();
        if (fails(list)) return { error: { message: 'falha' } };
        written.push(...list);
        return { error: null };
      },
      then: (resolve) => resolve({ count: written.length, error: null }),
    };
    return q;
  };
  return {
    from: query,
    auth: { admin: { listUsers: async () => ({ data: { users: [{ id: 'u1', email: 'dono@example.com' }] }, error: null }) } },
  };
}

const pluggy = {
  item: async () => ({ id: 'item', executionStatus: 'PARTIAL_SUCCESS', lastUpdatedAt: '2026-12-28T10:00:00Z', connector: { id: 1, name: 'Fulano Bank' }, statusDetail: { creditCards: { isUpdated: false } } }),
  accounts: async () => [{ id: 'c', type: 'CREDIT', name: 'Fulano', creditData: { balanceDueDate: '2026-12-05T00:00:00Z' } }],
  transactions: async () => [
    { id: 't1', date: '2026-11-10', description: 'PADARIA DO JOAO', amount: 1234.56, operationType: 'CARTAO', creditCardMetadata: { billId: 'b1' } },
    { id: 't2', date: '2026-11-30', description: 'PADARIA DO JOAO', amount: 1234.56, operationType: 'texto livre Fulano', creditCardMetadata: { billId: 'b2' } },
  ],
  bills: async () => [
    { id: 'b1', dueDate: '2026-12-05T00:00:00Z', totalAmount: 1234.56, financeCharges: [{ type: 'IOF', amount: 123456 }], payments: [] },
    { id: 'b2', dueDate: '2027-01-05T00:00:00Z', totalAmount: 1234.56, billClosingDate: '2026-12-28T00:00:00', payments: [{ valueType: 'FULL_PAYMENT', amount: 1234.56 }] },
  ],
};

test('records only counts and filled flags, once, for the owner', async () => {
  const written = [];
  const db = fakeDb(written);
  assert.equal(await billsDiagnostic(db, 'dono@example.com', async () => pluggy), true);
  const text = written.map((row) => row.ref).join('\n');
  for (const value of secret) assert.ok(!text.includes(value), `leaked ${value}`);
  assert.ok(written.every((row) => row.user_id === 'u1' && row.kind === 'diag_faturas' && row.ref.length <= 200));
  assert.match(text, /compras365=2 comBillId=2/);
  assert.match(text, /faturas=2 comFechamento=1/);
  assert.match(text, /encargos IOF=1/);
  assert.match(text, /tiposDeOperacao CARTAO=1,OUTRO=1/);
  assert.match(text, /comprasNaFaturaPeloMelhorDia=2\/2/);
  assert.match(text, /creditCards=nao/);
  assert.equal(await billsDiagnostic(db, 'dono@example.com', async () => pluggy), false, 'runs only once');
});

test('a failed final write still counts as run: it never takes the cron again', async () => {
  const written = [];
  const db = fakeDb(written, (rows) => rows[0].ref !== '000 inicio');
  assert.equal(await billsDiagnostic(db, 'dono@example.com', async () => pluggy), true);
  assert.deepEqual(written.map((row) => row.ref), ['000 inicio']);
  let calls = 0;
  assert.equal(await billsDiagnostic(db, 'dono@example.com', async () => { calls++; return pluggy; }), false);
  assert.equal(calls, 0);
});

test('saves each connection as it goes: a later cut keeps what was read', async () => {
  const written = [];
  // Every write after the first connection fails, as when the invocation hits its limit.
  let saves = 0;
  const db = fakeDb(written, () => ++saves > 2, ['a', 'b', 'c']);
  assert.equal(await billsDiagnostic(db, 'dono@example.com', async () => pluggy), true);
  const refs = written.map((row) => row.ref);
  assert.match(refs.join('\n'), /diagnostico conexoes=3/);
  assert.match(refs.join('\n'), /banco1 cartao1 faturas=2/);
  assert.ok(!refs.some((ref) => ref.includes('banco2')));
  const all = [];
  await billsDiagnostic(fakeDb(all, () => false, ['a', 'b']), 'dono@example.com', async () => pluggy);
  const numbers = all.map((row) => Number(row.ref.slice(0, 3)));
  assert.deepEqual(numbers, numbers.map((_, index) => index), 'numbered in one sequence');
});

test('without the start row it does not run, so the cron follows its normal schedule', async () => {
  let calls = 0;
  const written = [];
  const db = fakeDb(written, () => true);
  assert.equal(await billsDiagnostic(db, 'dono@example.com', async () => { calls++; return pluggy; }), false);
  assert.equal(calls, 0);
  assert.equal(written.length, 0);
});

test('does nothing without an owner', async () => {
  const written = [];
  assert.equal(await billsDiagnostic(fakeDb(written), undefined, async () => pluggy), false);
  assert.equal(await billsDiagnostic(fakeDb(written), 'outra@pessoa.com', async () => pluggy), false);
  assert.equal(written.length, 0);
});

test('splits long lines within the column limit', () => {
  const rows = chunks(['x'.repeat(400), 'y']);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((row) => row.length <= 200));
});
