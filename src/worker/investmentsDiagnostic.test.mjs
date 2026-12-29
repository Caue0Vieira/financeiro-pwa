import assert from 'node:assert/strict';
import { test } from 'node:test';
import { investmentsDiagnostic } from './investmentsDiagnostic.ts';

const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const secret = ['CDB SECRETO DO FULANO', 'Banco do Fulano', '98765', '4321.09', 'inv-secreto', 'dono@example.com', day(1).slice(0, 10), day(20).slice(0, 10)];

function fakeDb(written, fails = () => false, connections = ['item']) {
  const from = (table) => {
    const q = {
      select: () => q, eq: () => q, in: () => q, gt: () => q, order: () => q,
      limit: async () => ({
        data: table === 'pluggy_items' ? connections.map((id) => ({ item_id: id, own_app: true })) : [{ investment_id: 'row-1' }],
        error: null,
      }),
      insert: async (rows) => {
        const list = [rows].flat();
        if (fails(list)) return { error: { message: 'falha' } };
        written.push(...list);
        return { error: null };
      },
      then: (resolve) => resolve(table === 'notification_log'
        ? { count: written.length, error: null }
        : { data: [{ id: 'row-1', external_id: 'inv-secreto-1', closed: true }, { id: 'row-2', external_id: 'sumiu', closed: true }], error: null }),
    };
    return q;
  };
  return { from, auth: { admin: { listUsers: async () => ({ data: { users: [{ id: 'u1', email: 'dono@example.com' }] }, error: null }) } } };
}

const pluggy = {
  item: async () => ({ id: 'item', status: 'UPDATED', executionStatus: 'PARTIAL_SUCCESS', lastUpdatedAt: day(1), products: ['ACCOUNTS', 'INVESTMENTS'],
    connector: { id: 1, name: 'Banco do Fulano' }, statusDetail: { investments: { isUpdated: false } } }),
  investments: async () => [{ id: 'inv-secreto-1', name: 'CDB SECRETO DO FULANO', type: 'FIXED_INCOME', subtype: 'texto livre do Fulano', status: 'TOTAL_WITHDRAWAL',
    balance: 4321.09, amount: 98765, quantity: 0, date: day(1), institution: { name: 'Banco do Fulano' } }],
  investmentTransactions: async () => [{ id: 'm', type: 'SELL', date: day(1), amount: 98765 }, { id: 'n', type: 'BUY', date: day(20), amount: 4321.09 }],
};

test('records statuses, yes/no and age ranges only, once, for the owner', async () => {
  const written = [];
  const db = fakeDb(written);
  assert.equal(await investmentsDiagnostic(db, 'dono@example.com', async () => pluggy), true);
  const text = written.map((row) => row.ref).join('\n');
  for (const value of secret) assert.ok(!text.includes(value), `leaked ${value}`);
  assert.ok(written.every((row) => row.user_id === 'u1' && row.kind === 'diag_invest' && row.ref.length <= 200));
  const whole = written.map((row) => row.ref.slice(4)).join('');
  assert.match(whole, /status=UPDATED execucao=PARTIAL_SUCCESS bancoAtualizou=ate2d/);
  assert.match(whole, /detalhe investments=nao/);
  assert.match(whole, /enviados=1 noApp=2 noAppSemEnvio=1/);
  assert.match(whole, /noApp=encerrado tinhaValor=sim status=TOTAL_WITHDRAWAL tipo=FIXED_INCOME\/OUTRO saldo>0=sim bruto>0=sim qtd>0=nao/);
  assert.match(whole, /movimentos=2 ultimo=ate2d em30dias=BUY=1,SELL=1/);
  assert.equal(await investmentsDiagnostic(db, 'dono@example.com', async () => pluggy), false, 'runs only once');
});

test('without the start row it does not run; a later failed write never repeats it', async () => {
  let calls = 0;
  const appFor = async () => { calls++; return pluggy; };
  const nothing = [];
  assert.equal(await investmentsDiagnostic(fakeDb(nothing, () => true), 'dono@example.com', appFor), false);
  assert.equal(calls, 0);
  const written = [];
  const db = fakeDb(written, (rows) => rows[0].ref !== '000 inicio');
  assert.equal(await investmentsDiagnostic(db, 'dono@example.com', appFor), true);
  assert.equal(await investmentsDiagnostic(db, 'dono@example.com', appFor), false);
  assert.equal(calls, 1);
});

test('withdrawn ones are read first and each bank keeps its share of the reads', async () => {
  const read = [];
  const many = { ...pluggy, investments: async () => Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, status: i < 29 ? 'ACTIVE' : 'TOTAL_WITHDRAWAL' })),
    investmentTransactions: async (id) => { read.push(id); return []; } };
  assert.equal(await investmentsDiagnostic(fakeDb([], () => false, ['a', 'b']), 'dono@example.com', async () => many), true);
  assert.equal(read.length, 26);
  assert.deepEqual([read[0], read[13]], ['i29', 'i29']);
});

test('does nothing without an owner', async () => {
  const written = [];
  assert.equal(await investmentsDiagnostic(fakeDb(written), undefined, async () => pluggy), false);
  assert.equal(await investmentsDiagnostic(fakeDb(written), 'outra@pessoa.com', async () => pluggy), false);
  assert.equal(written.length, 0);
});

test('many investments on five connections stay within the 50 requests of one run', async () => {
  let calls = 0;
  const many = { ...pluggy, investments: async () => Array.from({ length: 20 }, (_, i) => ({ id: `i${i}`, status: 'ACTIVE' })),
    investmentTransactions: async () => { calls++; return []; } };
  const written = [];
  assert.equal(await investmentsDiagnostic(fakeDb(written, () => false, ['a', 'b', 'c', 'd', 'e']), 'dono@example.com', async () => many), true);
  assert.equal(calls, 5);
  assert.match(written.map((row) => row.ref.slice(4)).join(''), /movimentos=naoLido/);
});
