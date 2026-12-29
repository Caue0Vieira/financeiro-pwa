import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syncInvestments } from '../src/worker/investments.ts';

async function migrated() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
    grant usage on schema storage to authenticated; grant all on storage.objects to authenticated;
  `);
  const migrations = new URL('./migrations/', import.meta.url);
  for (const filename of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(filename, migrations), 'utf8');
    await db.exec(sql.replace('create extension if not exists pgcrypto;', ''));
  }
  return db;
}

// Migration 20261221120000_investments_pluggy: imported investments, owner isolation and the public rate tables.
test('imported investments are keyed by the Pluggy id, isolated per owner, and the rate tables are read-only for users', async () => {
  const db = await migrated();
  const [ana, bia] = ['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b2'];
  for (const id of [ana, bia]) await db.query('insert into auth.users(id) values ($1)', [id]);
  await db.query("insert into public.pluggy_items(user_id, item_id, connector_name) values ($1,'11111111-1111-4111-8111-111111111111','Banco Fictício')", [ana]);

  // What the Worker writes (service role, not bound by the policies).
  const imported = `
    insert into public.investments(user_id, source, external_id, pluggy_item_id, name, institution, value_cents, contributed_cents, as_of,
      asset_class, matures_on, issued_on, indexer, rate_pct, pluggy_type, pluggy_subtype)
    values ($1,'pluggy','inv-cdb','11111111-1111-4111-8111-111111111111','CDB 110% CDI','Banco Fictício',1045033,1000000,'2026-12-18',
      'fixed_income','2028-06-01','2026-06-01','cdi',110,'FIXED_INCOME','CDB')
    on conflict (user_id, external_id) do update set value_cents = excluded.value_cents, as_of = excluded.as_of
    returning id`;
  const first = (await db.query(imported, [ana])).rows[0].id;
  const again = (await db.query(imported.replace('1045033', '1051000').replace("'2026-12-18',\n      'fixed", "'2026-12-19',\n      'fixed"), [ana])).rows[0].id;
  assert.equal(again, first, 'the same Pluggy id updates the same row');
  assert.equal((await db.query('select count(*)::int as n from public.investments')).rows[0].n, 1);
  const [row] = (await db.query('select value_cents::int as value, as_of::text as day, source, indexer, rate_pct::int as rate from public.investments')).rows;
  assert.deepEqual(row, { value: 1051000, day: '2026-12-19', source: 'pluggy', indexer: 'cdi', rate: 110 });
  assert.equal((await db.query('select count(*)::int as n from public.investment_valuations')).rows[0].n, 2, 'each balance reported is kept as a valuation');

  await db.query("insert into public.investment_movements(user_id, investment_id, occurred_on, kind, amount_cents, source, external_id) values ($1,$2,'2026-06-01','contribution',600000,'pluggy','tx-1') on conflict (user_id, external_id) do nothing", [ana, first]);
  await db.query("insert into public.investment_movements(user_id, investment_id, occurred_on, kind, amount_cents, source, external_id) values ($1,$2,'2026-06-01','contribution',600000,'pluggy','tx-1') on conflict (user_id, external_id) do nothing", [ana, first]);
  assert.equal((await db.query('select count(*)::int as n from public.investment_movements')).rows[0].n, 1);

  // Rules of the schema.
  await assert.rejects(db.query("insert into public.investments(user_id, name, value_cents, as_of, source) values ($1,'x',1,'2026-01-01','pluggy')", [ana]), /investments_source_external/);
  await assert.rejects(db.query("insert into public.investments(user_id, name, value_cents, as_of, external_id) values ($1,'x',1,'2026-01-01','a')", [ana]), /investments_source_external/);
  await assert.rejects(db.query("insert into public.investments(user_id, name, value_cents, as_of, indexer) values ($1,'x',1,'2026-01-01','poupanca')", [ana]));
  await assert.rejects(db.query("update public.pluggy_items set investments_status = 'broken'"));
  await db.query("update public.pluggy_items set investments_status = 'reconnect', investments_synced_at = now()");

  // The balance before taxes follows the investment into its valuations; older ones stay without it.
  await db.query("update public.investments set value_cents = 1052000, gross_cents = 1060000, as_of = '2026-12-20' where id = $1", [first]);
  await db.query('update public.investments set gross_cents = 1061000 where id = $1', [first]);
  assert.deepEqual((await db.query('select snapshot_on::text as day, value_cents::int as value, gross_cents::int as gross from public.investment_valuations order by 1')).rows, [
    { day: '2026-12-18', value: 1045033, gross: null }, { day: '2026-12-19', value: 1051000, gross: null }, { day: '2026-12-20', value: 1052000, gross: 1061000 }]);
  await assert.rejects(db.query('update public.investments set gross_cents = -1'));

  // A manual investment (typed by hand) keeps working as before.
  await db.exec(`select set_config('request.jwt.claim.sub','${ana}',false); set role authenticated;`);
  await db.query("insert into public.investments(name, value_cents, as_of) values ('Poupança', 50000, '2026-12-01')");
  const mine = (await db.query('select name, source, external_id from public.investments order by name')).rows;
  assert.deepEqual(mine, [{ name: 'CDB 110% CDI', source: 'pluggy', external_id: 'inv-cdb' }, { name: 'Poupança', source: 'manual', external_id: null }]);
  const dashboard = (await db.query("select public.monthly_dashboard('2026-12-01') as value")).rows[0].value;
  assert.ok(dashboard.investments.some((x) => x.source === 'pluggy' && x.indexer === 'cdi' && x.matures_on === '2028-06-01'), 'the dashboard returns the new columns');
  assert.deepEqual((await db.query("select status from (select investments_status as status from public.pluggy_items) x")).rows, [{ status: 'reconnect' }]);

  // Someone else sees none of it.
  await db.exec("reset role; select set_config('request.jwt.claim.sub','" + bia + "',false); set role authenticated;");
  assert.equal((await db.query('select count(*)::int as n from public.investments')).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int as n from public.investment_movements')).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int as n from public.investment_valuations')).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int as n from public.pluggy_items')).rows[0].n, 0);

  // Public rate series: any signed-in user reads them, nobody but the Worker writes.
  await db.exec('reset role;');
  await db.query("insert into public.market_rates(series, ref_date, value) values ('cdi','2026-12-18',0.050788)");
  await db.query("insert into public.treasury_prices(bond, matures_on, ref_date, buy_pu, sell_pu, sell_rate) values ('Tesouro IPCA+','2035-05-15','2026-12-18',2640.67,2613.47,7.54)");
  await db.exec(`select set_config('request.jwt.claim.sub','${bia}',false); set role authenticated;`);
  assert.equal((await db.query('select count(*)::int as n from public.market_rates')).rows[0].n, 1);
  assert.equal((await db.query('select count(*)::int as n from public.treasury_prices')).rows[0].n, 1);
  await assert.rejects(db.query("insert into public.market_rates(series, ref_date, value) values ('cdi','2026-12-19',9)"));
  await assert.rejects(db.query("update public.market_rates set value = 9"));
  await assert.rejects(db.query("delete from public.treasury_prices"));
  await db.exec('reset role; set role anon;');
  await assert.rejects(db.query('select * from public.market_rates'));

  // Disconnecting the bank takes its imported investments away; the typed ones stay.
  await db.exec('reset role;');
  await db.query("delete from public.pluggy_items where item_id = '11111111-1111-4111-8111-111111111111'");
  assert.deepEqual((await db.query('select name from public.investments')).rows, [{ name: 'Poupança' }]);
  assert.equal((await db.query('select count(*)::int as n from public.investment_movements')).rows[0].n, 0);
  await db.close();
});

// Migration 20261229145000_investment_redeem_confirm: "já resgatei" and its undo, only by the owner of a marked position.
test('the owner confirms a position the bank stopped informing as redeemed, and can undo it', async () => {
  const db = await migrated();
  const [ana, bia] = ['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b2'];
  for (const id of [ana, bia]) await db.query('insert into auth.users(id) values ($1)', [id]);
  await db.query("insert into public.pluggy_items(user_id, item_id, connector_name) values ($1,'11111111-1111-4111-8111-111111111111','Banco Fictício')", [ana]);
  const [{ id }] = (await db.query(`insert into public.investments(user_id, source, external_id, pluggy_item_id, name, institution, value_cents, gross_cents, contributed_cents, as_of)
    values ($1,'pluggy','inv-cdb','11111111-1111-4111-8111-111111111111','CDB','Banco',100000,101000,90000,'2026-12-20') returning id`, [ana])).rows;
  const as = (user) => db.exec(`reset role; select set_config('request.jwt.claim.sub','${user}',false); set role authenticated;`);
  const row = async () => (await db.query('select closed, value_cents::int as value, gross_cents::int as gross, as_of::text as day, bank_silent_since::text as silent from public.investments where id = $1', [id])).rows[0];
  const worth = async () => (await db.query('select investments_cents::int as n from public.net_worth_snapshots order by snapshot_on desc limit 1')).rows[0]?.n;
  const history = async () => (await db.query('select snapshot_on::text as day, value_cents::int as value from public.investment_valuations order by 1')).rows;

  await as(ana);
  await assert.rejects(db.query('select public.confirm_investment_redeemed($1)', [id]), /não está esperando/, 'the bank still informs it');
  await db.exec('reset role');
  await db.query("update public.investments set bank_silent_since = '2026-12-25' where id = $1", [id]);
  const before = await row();
  await as(bia);
  await assert.rejects(db.query('select public.confirm_investment_redeemed($1)', [id]), /não está esperando/);
  await db.exec('reset role; set role anon;');
  await assert.rejects(db.query('select public.confirm_investment_redeemed($1)', [id]), /permission denied/);

  await as(ana);
  await db.query('select public.confirm_investment_redeemed($1)', [id]);
  await db.query('select public.confirm_investment_redeemed($1)', [id]);
  const after = await row();
  assert.deepEqual([after.closed, after.value, after.silent], [true, 0, null]);
  assert.equal(await worth(), 0);
  await as(bia);
  await assert.rejects(db.query('select public.undo_investment_redeemed($1)', [id]), /Não há resgate/);

  await as(ana);
  await db.query('select public.undo_investment_redeemed($1)', [id]);
  assert.deepEqual(await row(), before);
  assert.equal(await worth(), 100000);
  assert.deepEqual(await history(), [{ day: '2026-12-20', value: 100000 }]);
  await assert.rejects(db.query('select public.undo_investment_redeemed($1)', [id]), /Não há resgate/);
  await db.exec('reset role');
});

/** The part of the Supabase client the investments import uses, over the real database. */
function workerClient(db) {
  const parsers = { 20: Number, 1700: Number, 1082: (value) => value, 1184: (value) => value };
  const run = async (sql, values) => (await db.query(sql, values, { parsers })).rows;
  const from = (table) => {
    const q = { action: 'select', columns: '*', filters: [], order: '', limit: '' };
    const execute = async () => {
      const values = [];
      const bind = (value) => `$${values.push(value)}`;
      const operators = { eq: '=', gte: '>=', lt: '<' };
      const where = () => (q.filters.length ? ` where ${q.filters.map(([op, column, value]) => (op === 'in'
        ? `${column} = any(${bind(value)})` : `${column} ${operators[op]} ${bind(value)}`)).join(' and ')}` : '');
      if (q.action === 'upsert') {
        const saved = [];
        for (const row of q.payload) {
          values.length = 0;
          const columns = Object.keys(row);
          saved.push(...await run(`insert into public.${table} (${columns}) values (${columns.map((column) => bind(row[column]))})
            on conflict (${q.onConflict}) do update set ${columns.map((column) => `${column} = excluded.${column}`)} returning ${q.columns}`, values));
        }
        return saved;
      }
      if (q.action === 'update') {
        const set = Object.entries(q.payload).map(([column, value]) => `${column} = ${bind(value)}`);
        return run(`update public.${table} set ${set}${where()} returning ${q.columns}`, values);
      }
      return run(`select ${q.columns} from public.${table}${where()}${q.order}${q.limit}`, values);
    };
    const chain = {
      select(columns) { q.columns = columns; return chain; },
      upsert(payload, { onConflict }) { Object.assign(q, { action: 'upsert', payload, onConflict }); return chain; },
      update(payload) { Object.assign(q, { action: 'update', payload }); return chain; },
      eq(column, value) { q.filters.push(['eq', column, value]); return chain; },
      in(column, value) { q.filters.push(['in', column, value]); return chain; },
      gte(column, value) { q.filters.push(['gte', column, value]); return chain; },
      lt(column, value) { q.filters.push(['lt', column, value]); return chain; },
      order(column, { ascending }) { q.order = ` order by ${column} ${ascending ? 'asc' : 'desc'}`; return chain; },
      limit(count) { q.limit = ` limit ${count}`; return chain; },
      then(resolve, reject) { return execute().then((data) => ({ data, error: null }), (error) => ({ data: null, error })).then(resolve, reject); },
    };
    return chain;
  };
  return { from };
}

// Migration 20261229200000_investment_undo_replaced, with the Worker writing to the same database.
test('undoing a confirmed redemption is refused once another position took its place, and still works otherwise', async () => {
  const owner = '00000000-0000-0000-0000-0000000000a1';
  const cdb = { id: 'inv-cdb', name: 'CDB Fictício', type: 'FIXED_INCOME', subtype: 'CDB', balance: 1_000, amount: 1_000, date: '2026-12-18', dueDate: '2030-01-10', status: 'ACTIVE' };
  const share = { id: 'inv-acao', name: 'Ação Fictícia', code: 'XPTO3', type: 'EQUITY', subtype: 'STOCK', quantity: 10, balance: 500, amount: 500, date: '2026-12-18', status: 'ACTIVE' };
  /** A connection with `before`, then only the share: the other one goes quiet and is confirmed as redeemed. */
  async function confirmed(before = [cdb, share], kept = [share]) {
    const db = await migrated();
    await db.query('insert into auth.users(id) values ($1)', [owner]);
    await db.query("insert into public.pluggy_items(user_id, item_id, connector_name, status) values ($1,'item-1','Banco Fictício','UPDATED'), ($1,'item-2','Banco Fictício','UPDATED')", [owner]);
    const worker = workerClient(db);
    const sync = async (list, itemId = 'item-1') => {
      const result = await syncInvestments(worker, { investments: async () => list, investmentTransactions: async () => [], connector: async () => null },
        owner, { id: itemId, status: 'UPDATED', products: ['INVESTMENTS'], connector: { id: 1, name: 'Banco Fictício' } });
      assert.equal(result.status, 'synced');
      return result;
    };
    const call = async (name) => {
      const { id } = (await db.query("select id from public.investments where external_id = 'inv-cdb'")).rows[0];
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
      await db.exec('set role authenticated');
      try { await db.query(`select public.${name}($1)`, [id]); } finally { await db.exec('reset role'); }
    };
    const open = async () => (await db.query('select external_id, value_cents::int as value from public.investments where not closed order by external_id')).rows
      .map((row) => [row.external_id, row.value]);
    await sync(before);
    await sync(kept);
    return { sync, open, confirm: () => call('confirm_investment_redeemed'), undo: () => call('undo_investment_redeemed') };
  }
  const refused = (error) => error.code === 'CT001' && /mesmo dinheiro duas vezes/.test(error.message);
  const again = { ...cdb, id: 'inv-cdb-2', balance: 1_150, amount: 1_150 };

  for (const itemId of ['item-1', 'item-2']) {
    const bank = await confirmed();
    assert.equal((await bank.sync([share, again], itemId)).held, 1, 'the new id waits');
    await bank.confirm();
    await bank.sync([share, again], itemId);
    await assert.rejects(bank.undo(), refused, itemId);
    await bank.sync([share, again], itemId);
    assert.deepEqual(await bank.open(), [['inv-acao', 50_000], ['inv-cdb-2', 115_000]], itemId);
  }

  // Nothing took its place: the undo works, before and after the next sync.
  const alone = await confirmed();
  await alone.confirm();
  await alone.undo();
  await alone.sync([share]);
  assert.deepEqual(await alone.open(), [['inv-acao', 50_000], ['inv-cdb', 100_000]]);

  // A twin that was already there when the owner confirmed is not a replacement.
  const twin = { ...cdb, id: 'inv-cdb-gemeo' };
  const twins = await confirmed([cdb, twin, share], [twin, share]);
  await twins.confirm();
  await twins.sync([twin, share]);
  await twins.undo();
  assert.equal((await twins.open()).length, 3);

  // Nor is something that cannot be it (another maturity).
  const other = await confirmed();
  await other.confirm();
  await other.sync([share, { ...cdb, id: 'inv-outro', dueDate: '2031-05-20' }]);
  await other.undo();
  assert.equal((await other.open()).length, 3);
});

// Migration 20261229220000_investment_undo_reopened, with the Worker writing to the same database.
test('a redemption undo does not come back after the bank informs the position again and then closes it', async () => {
  const owner = '00000000-0000-0000-0000-0000000000a1';
  const cdb = { id: 'inv-cdb', name: 'CDB Fictício', type: 'FIXED_INCOME', subtype: 'CDB', balance: 1_000, amount: 1_000, date: '2026-12-18', dueDate: '2030-01-10', status: 'ACTIVE' };
  const share = { id: 'inv-acao', name: 'Ação Fictícia', code: 'XPTO3', type: 'EQUITY', subtype: 'STOCK', quantity: 10, balance: 500, amount: 500, date: '2026-12-18', status: 'ACTIVE' };
  const paid = { id: 'tx-resgate', date: '2026-12-20', type: 'SELL', amount: 1_000, netAmount: 1_000 };
  // The bank closes it either still listing it as withdrawn or by leaving it out of the list.
  for (const closedList of [[{ ...cdb, status: 'TOTAL_WITHDRAWAL', balance: 0, amount: 0 }, share], [share]]) {
    const db = await migrated();
    await db.query('insert into auth.users(id) values ($1)', [owner]);
    await db.query("insert into public.pluggy_items(user_id, item_id, connector_name, status) values ($1,'item-1','Banco Fictício','UPDATED')", [owner]);
    const worker = workerClient(db);
    const sync = async (list, movements = []) => {
      const result = await syncInvestments(worker, { investments: async () => list, investmentTransactions: async (id) => (id === 'inv-cdb' ? movements : []), connector: async () => null },
        owner, { id: 'item-1', status: 'UPDATED', products: ['INVESTMENTS'], connector: { id: 1, name: 'Banco Fictício' } });
      assert.equal(result.status, 'synced');
    };
    const row = async () => (await db.query("select id, closed, value_cents::int as value, redeemed_undo is not null as undo from public.investments where external_id = 'inv-cdb'")).rows[0];
    const call = async (name) => {
      const { id } = await row();
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
      await db.exec('set role authenticated');
      try { await db.query(`select public.${name}($1)`, [id]); } finally { await db.exec('reset role'); }
    };

    await sync([cdb, share]);
    await sync([share]);
    await call('confirm_investment_redeemed');
    // Still nothing from the bank: the undo stays.
    await sync([share]);
    assert.deepEqual([(await row()).closed, (await row()).undo], [true, true]);
    // The bank informs it again, then redeems it.
    await sync([cdb, share]);
    assert.deepEqual([(await row()).closed, (await row()).value, (await row()).undo], [false, 100_000, false]);
    await sync(closedList, [paid]);
    assert.deepEqual([(await row()).closed, (await row()).value, (await row()).undo], [true, 0, false]);
    await assert.rejects(call('undo_investment_redeemed'), /Não há resgate recente/);
    assert.equal((await db.query('select coalesce(sum(value_cents),0)::int as total from public.investments where not closed')).rows[0].total, 50_000);
  }
});
